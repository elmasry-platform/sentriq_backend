import { DB_CALL_TIMEOUT_MS, PostgrestError, PostgrestService } from './postgrest.service';
import { mapFormError } from '../forms/form-errors';

const svc = () => new PostgrestService({ supabaseUrl: 'https://r.supabase.co', supabaseAnonKey: 'anon' } as never);
/** A fetch that never answers on its own and rejects when its signal aborts, like the real one. */
const hanging = () => jest.fn().mockImplementation((_u: string, init: RequestInit) => new Promise((_res, rej) => { init.signal?.addEventListener('abort', () => rej(init.signal?.reason ?? new Error('aborted'))); }));

describe('PostgREST call timeout (mocked only: no real database)', () => {
  afterEach(() => jest.restoreAllMocks());
  it('select and rpc pass an 8 s abort signal and reject (no 60 s hang) when the signal fires', async () => {
    expect(DB_CALL_TIMEOUT_MS).toBe(3500);
    for (const call of [(s: PostgrestService) => s.select('v_forms', { select: '*' }, 't'), (s: PostgrestService) => s.rpc('form_save_draft', {}, 't')]) {
      const ctl = new AbortController();
      const spy = jest.spyOn(AbortSignal, 'timeout').mockReturnValue(ctl.signal);
      const f = hanging(); (global as unknown as { fetch: unknown }).fetch = f;
      const p = call(svc()).catch((e) => e);
      expect(spy).toHaveBeenCalledWith(3500);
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
