import request from 'supertest';
import { buildApp, Harness, MEMBERSHIP_ID } from '../../test/harness';

const T = '33333333-3333-4333-8333-333333333333';

/**
 * The capability guard's two questions, proven on a real route: `GET /v1/dashboard/hse-overview` declares
 * `view_hse_overview`, which is `hse.dashboard.read` in the catalogue.
 *
 * The case that matters is the deny row. `api.authorize` never reads `iam.company_access_rules`, so before this pass a
 * task-scope deny row could not stop a caller it allowed. These tests pin the answer to `api.effective_permission` and
 * keep the read/write evaluation for the case where that function has no rule row to judge.
 */
describe('the capability guard asks api.effective_permission first (CONTRACT §0.1, SPEC §4.3)', () => {
  let h: Harness;
  beforeAll(async () => { h = await buildApp(); });
  afterAll(async () => { await h.close(); });
  beforeEach(() => {
    h.rpc.length = 0;
    h.sel.length = 0;
    h.setRows({});
    h.setRpc(() => null);
    h.setAuthorize(true);
  });

  const call = () => request(h.app.getHttpServer()).get('/v1/dashboard/hse-overview').set('Authorization', 'Bearer tok').set('X-Tenant-Id', T);
  const effective = () => h.rpc.filter((c) => c.fn === 'effective_permission');
  const authorize = () => h.rpc.filter((c) => c.fn === 'authorize');
  const withVerdict = (allowed: boolean, reason: string) => {
    h.setRpc((fn) => (fn === 'effective_permission' ? [{ allowed, reason_key: reason }] : null));
  };

  it('a task-scope deny row refuses a caller api.authorize would have allowed', async () => {
    withVerdict(false, 'task_deny_overrides_broader_allow');
    h.setAuthorize(true);

    const res = await call();

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('capability_denied');
    // The membership id is the first argument, the catalogue key is the capability, and the scope is the whole company.
    expect(effective()).toEqual([
      { fn: 'effective_permission', args: { p_person: MEMBERSHIP_ID, p_tenant: T, p_capability: 'hse.dashboard.read', p_scope_type: 'company', p_scope_id: null } },
    ]);
    // api.authorize would have allowed this call: the refusal came from the rule row, which is the whole point.
    expect(authorize()).toEqual([]);
  });

  it('an explicit deny row refuses the call too', async () => {
    withVerdict(false, 'explicit_deny');
    expect((await call()).status).toBe(403);
  });

  it('an expired rule refuses the call even when the role model allows it', async () => {
    withVerdict(false, 'expired');
    expect((await call()).status).toBe(403);
  });

  it('an allow row opens the call without asking api.authorize', async () => {
    withVerdict(true, 'explicit_allow');
    h.setRpc((fn) => (fn === 'effective_permission' ? [{ allowed: true, reason_key: 'explicit_allow' }] : { asOfDate: '2026-12-15' }));

    const res = await call();

    expect(res.status).toBe(200);
    expect(authorize()).toEqual([]);
  });

  it('inherited_deny keeps a read-only role its read: api.authorize still decides that case, with the action', async () => {
    withVerdict(false, 'inherited_deny');
    h.setAuthorize(true);
    h.setRpc((fn) => (fn === 'effective_permission' ? [{ allowed: false, reason_key: 'inherited_deny' }] : { asOfDate: '2026-12-15' }));

    const res = await call();

    expect(res.status).toBe(200);
    expect(authorize()).toEqual([
      {
        fn: 'authorize',
        args: { p_tenant_id: T, p_permission_key: 'hse.dashboard.read', p_action: 'read', p_site_id: null, p_org_unit_id: null, p_task_kind: null, p_task_id: null },
      },
    ]);
  });

  it('inherited_deny with no role grant refuses the call', async () => {
    withVerdict(false, 'inherited_deny');
    h.setAuthorize(false);
    expect((await call()).status).toBe(403);
  });

  it('a caller with no membership in this company falls back to api.authorize, which refuses a stranger', async () => {
    h.setRows({ v_memberships: [] });
    h.setAuthorize(false);

    const res = await call();

    expect(res.status).toBe(403);
    expect(effective()).toEqual([]);
    expect(authorize()).toHaveLength(1);
  });

  it('the membership is read once per request, not once per guard', async () => {
    withVerdict(true, 'inherited_allow');
    h.setRpc((fn) => (fn === 'effective_permission' ? [{ allowed: true, reason_key: 'inherited_allow' }] : { asOfDate: '2026-12-15' }));

    await call();

    expect(h.sel.filter((c) => c.resource === 'v_memberships')).toHaveLength(1);
  });

  it('a platform route has no company rule to consult, so it is decided by api.authorize alone', async () => {
    h.setRows({ v_platform_operators: [] });

    const res = await request(h.app.getHttpServer()).get('/v1/platform/operators').set('Authorization', 'Bearer tok');

    expect(res.status).toBe(200);
    expect(effective()).toEqual([]);
    expect(authorize()).toEqual([
      {
        fn: 'authorize',
        args: { p_tenant_id: null, p_permission_key: 'platform.tenants.manage', p_action: 'read', p_site_id: null, p_org_unit_id: null, p_task_kind: null, p_task_id: null },
      },
    ]);
  });
});
