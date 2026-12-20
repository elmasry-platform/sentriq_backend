import { DB_CALL_TIMEOUT_MS, LIST_READ_TIMEOUT_MS, PostgrestError, PostgrestService } from './postgrest.service';
import { mapFormError } from '../forms/form-errors';

const svc = () => new PostgrestService({ supabaseUrl: 'https://r.supabase.co', supabaseAnonKey: 'anon' } as never);
/** A fetch that never answers on its own and rejects when its signal aborts, like the real one. */
const hanging = () => jest.fn().mockImplementation((_u: string, init: RequestInit) => new Promise((_res, rej) => { init.signal?.addEventListener('abort', () => rej(init.signal?.reason ?? new Error('aborted'))); }));

describe('PostgREST call timeout (mocked only: no real database)', () => {
  afterEach(() => jest.restoreAllMocks());
  it('a list read passes the longer read ceiling, and a write keeps the 3 s one', async () => {
    expect(DB_CALL_TIMEOUT_MS).toBe(3000);
    expect(LIST_READ_TIMEOUT_MS).toBe(6000);
    const spy = jest.spyOn(AbortSignal, 'timeout').mockReturnValue(new AbortController().signal);
    (global as unknown as { fetch: unknown }).fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => [] });
    await svc().select('v_inspections', { select: 'id' }, 't', 'api', LIST_READ_TIMEOUT_MS);
    expect(spy).toHaveBeenCalledWith(6000);
    spy.mockClear();
    await svc().select('v_inspections', { select: 'id' }, 't');
    expect(spy).toHaveBeenCalledWith(DB_CALL_TIMEOUT_MS);
    spy.mockRestore();
  });
  it('select and rpc pass a 3 s abort signal and reject (no 60 s hang) when the signal fires', async () => {
    expect(DB_CALL_TIMEOUT_MS).toBe(3000);
    for (const call of [(s: PostgrestService) => s.select('v_forms', { select: '*' }, 't'), (s: PostgrestService) => s.rpc('form_save_draft', {}, 't')]) {
      const ctl = new AbortController();
      const spy = jest.spyOn(AbortSignal, 'timeout').mockReturnValue(ctl.signal);
      const f = hanging(); (global as unknown as { fetch: unknown }).fetch = f;
      const p = call(svc()).catch((e) => e);
      expect(spy).toHaveBeenCalledWith(3000);
      expect((f.mock.calls[0][1] as RequestInit).signal).toBe(ctl.signal);
      ctl.abort(new DOMException('timed out', 'TimeoutError'));
      const err = (await p) as PostgrestError;
      expect(err).toBeInstanceOf(PostgrestError);
      expect([err.status, err.code]).toEqual([504, 'timeout']);
      const api = mapFormError(err) as unknown as { getStatus(): number; getResponse(): unknown };
      expect(api.getStatus()).toBe(504);
      expect(api.getResponse()).toEqual(expect.objectContaining({ code: 'database_timeout', outcomeUnknown: true }));
      spy.mockRestore();
    }
  });
});
