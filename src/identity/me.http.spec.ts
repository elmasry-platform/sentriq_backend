import request from 'supertest';
import { buildApp, Harness } from '../../test/harness';

const T = '33333333-3333-4333-8333-333333333333';
const M = '2f42ca82-3c8d-45ac-8565-1eeb13e44ae3';

describe('GET /v1/me and /v1/me/tenants (CONTRACT §2)', () => {
  let h: Harness;
  beforeAll(async () => { h = await buildApp(); });
  afterAll(async () => { await h.close(); });
  beforeEach(() => { h.rpc.length = 0; h.sel.length = 0; h.setRpc(() => null); h.setAuthorize(false); });

  const me = (query = '', accept?: string) => {
    const req = request(h.app.getHttpServer()).get(`/v1/me${query}`).set('Authorization', 'Bearer tok');
    return accept ? req.set('Accept-Language', accept) : req;
  };

  it('answers the caller identity from the token and the membership from the database, with the role route', async () => {
    h.setRows({ v_memberships: [{ membershipId: M, workspaceId: T, displayName: 'Ahmed Hassan', email: 'ahmed@northstar.demo', role: 'company_superadmin', membershipLevel: 'company_superadmin', status: 'active' }] });
    const res = await me();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ personId: M, name: 'Ahmed Hassan', nameAr: 'Ahmed Hassan', membershipRole: 'company_superadmin', companyId: T, defaultRoute: '/company/home', locale: 'en' });
  });

  it('a platform operator lands on the platform workspace, and Arabic is read from Accept-Language', async () => {
    h.setRows({ v_memberships: [] });
    h.setAuthorize(true);
    const res = await me('', 'ar-EG');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ platformRole: 'platform_owner', defaultRoute: '/platform/overview', locale: 'ar', personId: null });
    // The database keys permissions in dotted form. Asking with the contract's flat spelling made a real Platform
    // Owner read as no operator at all, so the exact key the catalogue knows is part of the contract here.
    expect(h.rpc.filter((call) => call.fn === 'authorize').map((call) => call.args.p_permission_key))
      .toEqual(['platform.operators.manage']);
  });

  it('refuses a companyId that is not a uuid before any read', async () => {
    const res = await me('?companyId=nope');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_tenant_id');
    expect(h.sel).toHaveLength(0);
  });

  it('lists the companies the caller may enter', async () => {
    h.setRows({ v_my_tenants: [{ id: T, code: 'NSM-01', name: 'Northstar Mining', nameAr: 'نورث ستار', status: 'active', role: 'company_superadmin' }] });
    const res = await request(h.app.getHttpServer()).get('/v1/me/tenants').set('Authorization', 'Bearer tok');
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([{ id: T, code: 'NSM-01', name: 'Northstar Mining', nameAr: 'نورث ستار', status: 'active', role: 'company_superadmin' }]);
    expect(h.sel[0]).toMatchObject({ resource: 'v_my_tenants', query: { select: '*', order: 'name.asc' } });
  });

  it('requires a bearer token on both routes', async () => {
    expect((await request(h.app.getHttpServer()).get('/v1/me')).status).toBe(401);
    expect((await request(h.app.getHttpServer()).get('/v1/me/tenants')).status).toBe(401);
  });
});
