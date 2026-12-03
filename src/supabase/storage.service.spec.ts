import { StorageService } from './storage.service';
describe('StorageService', () => {
  it('encodes each path segment and uses the caller token', async () => {
    const f = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ signedURL: '/object/sign/b/x?token=1' }) });
    (global as unknown as { fetch: unknown }).fetch = f;
    const s = new StorageService({ supabaseUrl: 'https://r.supabase.co', supabaseAnonKey: 'anon' } as never);
    await s.signedDownloadUrl('sentriq-hse-evidence', 'tenant/a b/../c#d?.jpg', 600, 'tokA');
    const [url, init] = f.mock.calls[0];
    expect(url).toBe('https://r.supabase.co/storage/v1/object/sign/sentriq-hse-evidence/tenant/a%20b/..%2F'.replace('..%2F', '..') + '/c%23d%3F.jpg');
    expect(init.headers.authorization).toBe('Bearer tokA');
  });

  it('readPrefix reads at most maxBytes with the caller token, cancels the stream, and fails closed', async () => {
    const cancel = jest.fn().mockResolvedValue(undefined);
    const chunks = [Uint8Array.from([1, 2, 3]), Uint8Array.from([4, 5, 6])];
    const reader = { read: jest.fn(async () => (chunks.length ? { done: false, value: chunks.shift() } : { done: true })), cancel };
    const f = jest.fn().mockResolvedValue({ ok: true, status: 200, body: { getReader: () => reader } });
    (global as unknown as { fetch: unknown }).fetch = f;
    const s = new StorageService({ supabaseUrl: 'https://r.supabase.co', supabaseAnonKey: 'anon' } as never);
    expect(Array.from(await s.readPrefix('bk', 'a b/c.jpg', 4, 'tokA'))).toEqual([1, 2, 3, 4]);
    expect(f.mock.calls[0][0]).toBe('https://r.supabase.co/storage/v1/object/authenticated/bk/a%20b/c.jpg'); expect(f.mock.calls[0][1].headers.authorization).toBe('Bearer tokA'); expect(cancel).toHaveBeenCalled();
    (global as unknown as { fetch: unknown }).fetch = jest.fn().mockResolvedValue({ ok: false, status: 404, body: null });
    await expect(s.readPrefix('bk', 'x', 4, 't')).rejects.toThrow('storage_read_404');
    (global as unknown as { fetch: unknown }).fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, body: { getReader: () => ({ read: async () => ({ done: true }), cancel }) } });
    await expect(s.readPrefix('bk', 'x', 4, 't')).rejects.toThrow('storage_read_empty');
  });
});
