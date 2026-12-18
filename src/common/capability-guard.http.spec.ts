import request from 'supertest';
import { buildApp, Harness, MEMBERSHIP_ID } from '../../test/harness';

const T = '33333333-3333-4333-8333-333333333333';

/**
 * The capability guard asks one composed question: `api.route_authorize`. The database function applies the precedence
 * the guard used to apply by hand - an allow row opens the call, a rule row's refusal closes it (a task-scope deny row
 * included, which `api.authorize` alone could never see), and `inherited_deny` hands the decision to the role model with
 * the request's action. The SQL equivalence for that composition lives in the database repo
 * (supabase/verification/202612180097_route_authorize_equivalence.sql); these tests pin the guard's side: one call, the
 * right arguments, and a deny that fails closed.
 *
 * The route is `GET /v1/dashboard/hse-overview`, which declares `view_hse_overview`, i.e. `hse.dashboard.read`.
 */
describe('the capability guard asks api.route_authorize once per request (CONTRACT §0.1, SPEC §4.3)', () => {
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
  const composed = () => h.rpc.filter((c) => c.fn === 'route_authorize');
  const withVerdict = (allowed: boolean, reason: string) => {
    h.setRpc((fn) => (fn === 'route_authorize' ? [{ allowed, reason_key: reason }] : null));
  };

  it('asks the composed function once, with the membership, the catalogue key, the tenant and the route action', async () => {
    withVerdict(true, 'explicit_allow');

    const res = await call();

    // Not 403 is what this spec is about: the guard let the request through. What the handler answers afterwards (502
    // here, because this harness has no database behind it) belongs to the route's own spec.
    expect(res.status).not.toBe(403);
    expect(composed()).toEqual([
      { fn: 'route_authorize', args: { p_tenant: T, p_membership: MEMBERSHIP_ID, p_capability: 'hse.dashboard.read', p_action: 'read' } },
    ]);
    // The two separate resolvers are gone from the request path: the composed call carries both questions.
    expect(h.rpc.filter((c) => c.fn === 'effective_permission')).toEqual([]);
    expect(h.rpc.filter((c) => c.fn === 'authorize')).toEqual([]);
  });

  it('a refusal refuses the call, whatever the reason: allow rows and rule rows are decided in the database', async () => {
    for (const reason of ['task_deny_overrides_broader_allow', 'explicit_deny', 'expired', 'inherited_deny', 'no_grant']) {
      withVerdict(false, reason);
      const res = await call();
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('capability_denied');
    }
  });

  it('an answer that is not a literal true denies: a missing row, a string, a null', async () => {
    for (const answer of [[], [{}], [{ allowed: 'true' }], [{ allowed: null }]]) {
      h.setRpc((fn) => (fn === 'route_authorize' ? answer : null));
      const res = await call();
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('capability_denied');
    }
  });

  it('a database fault stops the request instead of letting it through', async () => {
    h.setRpc((fn) => {
      if (fn === 'route_authorize') throw new Error('boom');
      return null;
    });
    const res = await call();
    expect(res.status).toBeGreaterThanOrEqual(500);
  });

  it('a caller with no membership in the company is refused, and the composed call says so', async () => {
    h.setRows({});
    withVerdict(false, 'inherited_deny');

    const res = await call();

    expect(res.status).toBe(403);
    expect(composed()).toHaveLength(1);
    expect(composed()[0].args).toMatchObject({ p_tenant: T, p_capability: 'hse.dashboard.read', p_action: 'read' });
  });
});
