import { PostgrestService } from './postgrest.service';

const svc = () => new PostgrestService({ supabaseUrl: 'https://r.supabase.co', supabaseAnonKey: 'anon' } as never);
const jsonRes = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) }) as unknown as Response;

describe('PostgREST rpc retry predicate (mocked only: no real database)', () => {
  afterEach(() => jest.restoreAllMocks());
  const run = async (responses: Array<() => Promise<Response>>) => {
    const f = jest.fn();
    responses.forEach((r) => f.mockImplementationOnce(r));
    f.mockImplementation(() => Promise.reject(new Error('unexpected extra fetch')));
    (global as unknown as { fetch: unknown }).fetch = f;
    const out = await svc().rpc('inspection_sync', {}, 't').then((v) => ({ v }), (e) => ({ e }));
    return { f, out };
  };
  it('a write timeout (AbortSignal TimeoutError) is NOT retried: exactly 1 fetch call', async () => {
    const { f, out } = await run([() => Promise.reject(new DOMException('timed out', 'TimeoutError'))]);
    expect(f).toHaveBeenCalledTimes(1);
    expect((out as { e: { status: number } }).e.status).toBe(504);
  });
  it('an abort is NOT retried: exactly 1 fetch call', async () => {
    const { f } = await run([() => Promise.reject(new DOMException('aborted', 'AbortError'))]);
    expect(f).toHaveBeenCalledTimes(1);
  });
  it('conflicts 40001 and P0409 and a 500 are NOT retried: 1 fetch call each', async () => {
    for (const [status, code] of [[409, '40001'], [409, 'P0409'], [500, 'XX000']] as const) {
      const { f } = await run([() => Promise.resolve(jsonRes(status, { code, message: 'x' }))]);
      expect(f).toHaveBeenCalledTimes(1);
    }
  });
  it('a lock timeout 55P03 is retried exactly once (2 fetch calls), then succeeds', async () => {
    const { f, out } = await run([() => Promise.resolve(jsonRes(400, { code: '55P03', message: 'lock timeout' })), () => Promise.resolve(jsonRes(200, { ok: 1 }))]);
    expect(f).toHaveBeenCalledTimes(2);
    expect((out as { v: unknown }).v).toEqual({ ok: 1 });
  });
  it('two lock timeouts in a row stop after 2 fetch calls', async () => {
    const lock = () => Promise.resolve(jsonRes(400, { code: '55P03', message: 'lock timeout' }));
    const { f } = await run([lock, lock]);
    expect(f).toHaveBeenCalledTimes(2);
  });
  it('rpcSingle: a lock timeout 55P03 is NOT retried: exactly 1 fetch call, and the error is passed on', async () => {
    const f = jest.fn().mockImplementation(() => Promise.resolve(jsonRes(400, { code: '55P03', message: 'lock timeout' })));
    (global as unknown as { fetch: unknown }).fetch = f;
    await expect(svc().rpcSingle('can_list_inspections', {}, 't')).rejects.toBeDefined();
    expect(f).toHaveBeenCalledTimes(1);
  });
});
