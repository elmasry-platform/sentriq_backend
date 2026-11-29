import { DB_CALL_TIMEOUT_MS, PostgrestService } from './postgrest.service';

const svc = () => new PostgrestService({ supabaseUrl: 'https://r.supabase.co', supabaseAnonKey: 'anon' } as never);
/** A fetch that never answers on its own and rejects when its signal aborts, like the real one. */
const hanging = () => jest.fn().mockImplementation((_u: string, init: RequestInit) => new Promise((_res, rej) => { init.signal?.addEventListener('abort', () => rej(init.signal?.reason ?? new Error('aborted'))); }));

describe('PostgREST call timeout (mocked only: no real database)', () => {
  afterEach(() => jest.restoreAllMocks());
  it('select and rpc pass an 8 s abort signal and reject (no 60 s hang) when the signal fires', async () => {
    expect(DB_CALL_TIMEOUT_MS).toBe(8000);
    for (const call of [(s: PostgrestService) => s.select('v_forms', { select: '*' }, 't'), (s: PostgrestService) => s.rpc('form_save_draft', {}, 't')]) {
      const ctl = new AbortController();
      const spy = jest.spyOn(AbortSignal, 'timeout').mockReturnValue(ctl.signal);
      const f = hanging(); (global as unknown as { fetch: unknown }).fetch = f;
      const p = call(svc()).catch((e) => e);
      expect(spy).toHaveBeenCalledWith(8000);
      expect((f.mock.calls[0][1] as RequestInit).signal).toBe(ctl.signal);
      ctl.abort(new Error('timeout'));
      expect(await p).toBeInstanceOf(Error);
      spy.mockRestore();
    }
  });
});
