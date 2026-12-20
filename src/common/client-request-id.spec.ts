import { clientRequestId } from './client-request-id';

describe('clientRequestId', () => {
  const uuid = 'f1000000-0000-4000-8000-000000000001';

  it('uses a uuid the caller sent, as it is', () => {
    expect(clientRequestId(uuid)).toBe(uuid);
  });

  it('turns any other key into a stable uuid, so a retry is the same request', () => {
    const a = clientRequestId('invite-nour-1');
    const b = clientRequestId('invite-nour-1');
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(clientRequestId('invite-nour-2')).not.toBe(a);
  });

  it('gives a fresh uuid when there is no key at all', () => {
    const a = clientRequestId(undefined);
    const b = clientRequestId('   ');
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
  });
});
