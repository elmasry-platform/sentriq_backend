import { HttpException } from '@nestjs/common';
import { BusyException, LOCK_RETRIES, PostgrestError, PostgrestService } from './postgrest.service';
import { mapFormError } from '../forms/form-errors';
import { BusyFilter } from '../busy.filter';

const svc = () => new PostgrestService({ supabaseUrl: 'https://r.supabase.co', supabaseAnonKey: 'anon' } as never);
const res = (ok: boolean, status: number, body: unknown) => ({ ok, status, json: async () => body });
const lock = () => res(false, 503, { code: '55P03', message: 'canceling statement due to lock timeout' });
const setFetch = (f: jest.Mock) => { (global as unknown as { fetch: unknown }).fetch = f; };
const status = (e: unknown) => (e as HttpException).getStatus();

describe('lock timeout (55P03) handling', () => {
  beforeEach(() => jest.useFakeTimers({ doNotFake: ['nextTick'] }));
  afterEach(() => jest.useRealTimers());

  const run = async (p: Promise<unknown>) => { const r = p.catch((e) => e); await jest.runAllTimersAsync(); return r; };

  it('retries after 55P03 and returns the result when the 2nd attempt works', async () => {
    const f = jest.fn().mockResolvedValueOnce(lock()).mockResolvedValueOnce(res(true, 200, 7));
    setFetch(f);
    expect(await run(svc().rpc('form_save_draft', {}, 't'))).toBe(7);
    expect(f).toHaveBeenCalledTimes(2);
  });
  it('every attempt still 55P03: gives up after the retry budget and the API answers 503 busy_retry', async () => {
    const f = jest.fn().mockImplementation(async () => lock());
    setFetch(f);
    const e = await run(svc().rpc('form_save_draft', {}, 't'));
    expect(f).toHaveBeenCalledTimes(1 + LOCK_RETRIES);
    expect(e).toBeInstanceOf(PostgrestError);
    const mapped = mapFormError(e) as BusyException;
    expect(mapped).toBeInstanceOf(BusyException);
    expect(mapped.getStatus()).toBe(503);
    expect(mapped.getResponse()).toEqual({ code: 'busy_retry', retryAfterSeconds: 1 });
  });
  it.each([['40001', 'form_revision_conflict'], ['P0409', 'form_revision_conflict']])('never retries %s (real conflict)', async (code, msg) => {
    const f = jest.fn().mockResolvedValue(res(false, 409, { code, message: msg }));
    setFetch(f);
    const e = await run(svc().rpc('form_save_draft', {}, 't'));
    expect(f).toHaveBeenCalledTimes(1);
    expect(status(mapFormError(e))).toBe(409);
  });
  it('P0409 with the revision conflict message maps to 409, not 503 or 502', () => {
    expect(status(mapFormError(new PostgrestError(400, 'P0409', 'form_revision_conflict')))).toBe(409);
  });
  it('does not retry other errors', async () => {
    const f = jest.fn().mockResolvedValue(res(false, 403, { code: '42501', message: 'x' }));
    setFetch(f);
    await run(svc().rpc('x', {}, 't'));
    expect(f).toHaveBeenCalledTimes(1);
  });
  it('filter sets Retry-After: 1 and status 503', () => {
    const headers: Record<string, string> = {}; let st = 0; let body: unknown;
    const resp = { setHeader: (k: string, v: string) => { headers[k] = v; }, status: (s: number) => { st = s; return { json: (b: unknown) => { body = b; } }; } };
    new BusyFilter().catch(new BusyException(), { switchToHttp: () => ({ getResponse: () => resp }) } as never);
    expect(headers['Retry-After']).toBe('1'); expect(st).toBe(503); expect(body).toEqual({ code: 'busy_retry', retryAfterSeconds: 1 });
  });
});
