import { resolveTenantId, tenantIdOf, optionalTenantId } from './tenant';

const T = '33333333-3333-4333-8333-333333333333';
const U = '11111111-1111-4111-8111-111111111111';

describe('the active company (CONTRACT §0, DECISION-2)', () => {
  it('reads X-Tenant-Id, and the pre-journey ?tenantId as a fallback', () => {
    expect(resolveTenantId({ headers: { 'x-tenant-id': T } })).toBe(T);
    expect(resolveTenantId({ headers: {}, query: { tenantId: T } })).toBe(T);
    expect(resolveTenantId({ headers: { 'x-tenant-id': T }, query: { tenantId: T } })).toBe(T);
  });

  it('refuses two different companies in one request instead of picking one', () => {
    expect(() => resolveTenantId({ headers: { 'x-tenant-id': T }, query: { tenantId: U } })).toThrow();
  });

  it('refuses a missing or malformed value', () => {
    for (const req of [{ headers: {} }, { headers: { 'x-tenant-id': 'nope' } }, { headers: {}, query: { tenantId: 'nope' } }, { headers: { 'x-tenant-id': '' } }]) {
      expect(() => resolveTenantId(req)).toThrow();
    }
  });

  it('resolves once per request so a guard and a handler cannot disagree', () => {
    const req: { headers: Record<string, string>; tenantId?: string } = { headers: { 'x-tenant-id': T } };
    expect(tenantIdOf(req)).toBe(T);
    req.headers = { 'x-tenant-id': U };
    expect(tenantIdOf(req)).toBe(T);
  });

  it('optionalTenantId allows absence but still refuses a bad value', () => {
    expect(optionalTenantId({ headers: {} })).toBeUndefined();
    expect(optionalTenantId({ headers: { 'x-tenant-id': T } })).toBe(T);
    expect(() => optionalTenantId({ headers: { 'x-tenant-id': 'bad' } })).toThrow();
  });
});
