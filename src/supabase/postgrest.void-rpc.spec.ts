import { PostgrestError, PostgrestService } from './postgrest.service';

const svc = () => new PostgrestService({ supabaseUrl: 'https://r.supabase.co', supabaseAnonKey: 'anon' } as never);
const res = (status: number, text: string) => ({ ok: status >= 200 && status < 300, status, text: () => Promise.resolve(text), json: () => (text === '' ? Promise.reject(new SyntaxError('Unexpected end of JSON input')) : Promise.resolve(JSON.parse(text))) }) as unknown as Response;

describe('rpc response body (mocked only: no real database)', () => {
  afterEach(() => jest.restoreAllMocks());
  const call = async (r: Response) => {
    (global as unknown as { fetch: unknown }).fetch = jest.fn().mockResolvedValue(r);
    return svc().rpc('form_submit_for_approval', {}, 't').then((v) => ({ v }), (e) => ({ e }));
  };
  it('204 with an empty body (void function) gives null', async () => {
    expect(await call(res(204, ''))).toEqual({ v: null });
  });
  it('200 with an empty body gives null', async () => {
    expect(await call(res(200, ''))).toEqual({ v: null });
  });
  it('200 with JSON is parsed as before', async () => {
    expect(await call(res(200, '{"a":1}'))).toEqual({ v: { a: 1 } });
    expect(await call(res(200, '2'))).toEqual({ v: 2 });
    expect(await call(res(200, 'null'))).toEqual({ v: null });
  });
  it('200 with a body that is not JSON is a PostgrestError 502, not a raw SyntaxError', async () => {
    const out = (await call(res(200, '<html>oops</html>'))) as { e: unknown };
    expect(out.e).toBeInstanceOf(PostgrestError);
    expect((out.e as PostgrestError).status).toBe(502);
  });
  it('an error status still goes through the error path', async () => {
    const out = (await call(res(400, '{"code":"23514","message":"form_status_unchanged"}'))) as { e: PostgrestError };
    expect(out.e).toBeInstanceOf(PostgrestError);
    expect(out.e.code).toBe('23514');
  });
});
