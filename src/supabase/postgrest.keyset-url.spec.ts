import { PostgrestService } from './postgrest.service';

describe('PostgREST URL for a keyset filter', () => {
  it('percent-encodes the "+" of a timestamp offset (%2B), so it is not read as a space', async () => {
    const f = jest.fn().mockResolvedValue({ ok: true, json: async () => [] });
    (global as unknown as { fetch: unknown }).fetch = f;
    const svc = new PostgrestService({ supabaseUrl: 'https://r.supabase.co', supabaseAnonKey: 'anon' } as never);
    const t = '2026-11-27T20:04:11.945647+00:00';
    await svc.select('v_inspections', { select: 'id', or: `(updatedAt.lt.${t},and(updatedAt.eq.${t},id.lt.00000000-0000-4000-8000-000000000001))` }, 'tok');
    const url = String(f.mock.calls[0][0]);
    expect(url).toContain('%2B00%3A00'); expect(url).not.toMatch(/\+00/);
    expect(new URL(url).searchParams.get('or')).toContain(`updatedAt.lt.${t}`);
  });
});
