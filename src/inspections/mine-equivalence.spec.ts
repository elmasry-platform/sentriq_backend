import { InspectionReadService } from './read.service';
import { PostgrestService } from '../supabase/postgrest.service';

/**
 * mine=true: the new filter (inspectorMembershipId = the caller's own membership id) returns the same rows as the old one (inspectorId = caller user id on the view's joined column).
 * MOCKED ONLY: a tiny in-memory model of api.v_inspections and api.v_memberships under the rules read from the TEST catalog:
 *  - iam.memberships is unique on (tenant_id, user_id); the view column inspectorId is memberships.user_id of inspector_membership_id (LEFT JOIN, so null when the membership row is not visible to the caller or the inspection has no inspector membership);
 *  - policy membership_read: a narrow caller sees only their own membership row; a manager sees all.
 * Not a database run and not a performance claim.
 */
const T = '33333333-3333-4333-8333-333333333333', T2 = '99999999-9999-4999-8999-999999999999';
const U = { me: 'aaaaaaaa-0000-4000-8000-000000000001', other: 'aaaaaaaa-0000-4000-8000-000000000002', third: 'aaaaaaaa-0000-4000-8000-000000000003' };
const M = { me: 'bbbbbbbb-0000-4000-8000-000000000001', other: 'bbbbbbbb-0000-4000-8000-000000000002', third: 'bbbbbbbb-0000-4000-8000-000000000003', meT2: 'bbbbbbbb-0000-4000-8000-0000000000f1' };
const memberships = [
  { tenant: T, id: M.me, user: U.me }, { tenant: T, id: M.other, user: U.other }, { tenant: T, id: M.third, user: U.third }, { tenant: T2, id: M.meT2, user: U.me },
];
const insp = (n: number, tenant: string, mem: string | null) => ({ id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, tenant, mem, updatedAt: `2026-11-30T10:00:${String(n % 60).padStart(2, '0')}.000000+00:00` });
const inspections = [
  ...Array.from({ length: 30 }, (_, i) => insp(i + 1, T, [M.me, M.other, M.third, null][i % 4])),
  insp(101, T2, M.meT2), insp(102, T2, null),
];

function world(narrow: boolean) {
  const seenByCaller = (m: (typeof memberships)[number]) => !narrow || m.user === U.me; // membership_read for a narrow caller
  const viewRows = (tenant: string) => inspections.filter((i) => i.tenant === tenant).map((i) => {
    const m = memberships.find((x) => x.id === i.mem && x.tenant === i.tenant);
    return { id: i.id, workspaceId: i.tenant, inspectorMembershipId: i.mem, inspectorId: m && seenByCaller(m) ? m.user : null, updatedAt: i.updatedAt };
  });
  const calls: Array<[string, Record<string, string>]> = [];
  const select = jest.fn(async (view: string, q: Record<string, string>) => {
    calls.push([view, q]);
    const eq = (v: string) => v.replace(/^eq\./, '');
    if (view === 'v_memberships') return memberships.filter((m) => seenByCaller(m) && m.user === eq(q.id) && m.tenant === eq(q.workspaceId)).map((m) => ({ membershipId: m.id }));
    let rows = viewRows(eq(q.workspaceId));
    if (q.inspectorId) rows = rows.filter((r) => r.inspectorId === eq(q.inspectorId));
    if (q.inspectorMembershipId) rows = rows.filter((r) => r.inspectorMembershipId === eq(q.inspectorMembershipId));
    return rows.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.id < b.id ? 1 : -1)).slice(0, Number(q.limit));
  });
  const svc = new InspectionReadService({ select, rpcSingle: jest.fn().mockResolvedValue(true) } as unknown as PostgrestService);
  return { select, svc, calls, viewRows };
}
const OLD = (viewRows: (t: string) => Array<{ id: string; inspectorId: string | null }>, tenant: string, user: string) => viewRows(tenant).filter((r) => r.inspectorId === user).map((r) => r.id).sort();

describe('mine=true by inspectorMembershipId equals the old inspectorId filter (mocked model only)', () => {
  it.each([['narrow caller (own membership row only)', true], ['manager (sees every membership)', false]])('%s: same ids as inspectorId = user', async (_n, narrow) => {
    for (const [user, tenant] of [[U.me, T], [U.other, T], [U.third, T], [U.me, T2]] as const) {
      const { svc, viewRows } = world(narrow);
      const got = (await svc.list('tok', { tenantId: tenant, mine: true, limit: 200 } as never, user) as Array<{ id: string }>).map((r) => r.id).sort();
      const old = OLD(viewRows, tenant, user);
      if (narrow && user !== U.me) { expect(got).toEqual([]); continue; } // a narrow caller cannot see another user's membership: the old filter matched nothing for that user too
      if (narrow) { expect(got).toEqual(old); continue; }
      expect(got).toEqual(old);
    }
  });
  it('narrow caller: own rows match the old filter even though other inspectors show inspectorId null; rows without an inspector membership are in neither result', async () => {
    const { svc, viewRows } = world(true);
    const got = (await svc.list('tok', { tenantId: T, mine: true, limit: 200 } as never, U.me) as Array<{ id: string }>).map((r) => r.id).sort();
    expect(got).toEqual(OLD(viewRows, T, U.me));
    expect(got.length).toBe(inspections.filter((i) => i.tenant === T && i.mem === M.me).length);
    expect(viewRows(T).some((r) => r.inspectorMembershipId === null && r.inspectorId === null)).toBe(true);
    expect(got.every((id) => viewRows(T).find((r) => r.id === id)?.inspectorMembershipId === M.me)).toBe(true);
  });
  it('never uses the request for the membership: other tenant gives that tenant membership only; a caller with no readable membership in the tenant gets []', async () => {
    const { svc, calls } = world(true);
    const rowsT2 = await svc.list('tok', { tenantId: T2, mine: true, limit: 200 } as never, U.me) as Array<{ id: string }>;
    expect(rowsT2.map((r) => r.id)).toEqual([insp(101, T2, M.meT2).id]);
    expect(calls.find(([v]) => v === 'v_memberships')?.[1]).toMatchObject({ id: `eq.${U.me}`, workspaceId: `eq.${T2}`, limit: '1' });
    const ghost = '77777777-7777-4777-8777-777777777777';
    expect(await svc.list('tok', { tenantId: T, mine: true, limit: 200 } as never, ghost)).toEqual([]);
    expect(calls.filter(([v]) => v === 'v_inspections')).toHaveLength(1); // the ghost call stopped before the list read
  });
  it('the list query for mine carries inspectorMembershipId and no inspectorId; without mine no membership read happens', async () => {
    const { svc, calls } = world(false);
    await svc.list('tok', { tenantId: T, mine: true, limit: 5 } as never, U.me);
    const list = calls.find(([v]) => v === 'v_inspections')![1];
    expect(list.inspectorMembershipId).toBe(`eq.${M.me}`); expect(list.inspectorId).toBeUndefined();
    calls.length = 0; await svc.list('tok', { tenantId: T, limit: 5 } as never, U.me);
    expect(calls.map(([v]) => v)).toEqual(['v_inspections']);
  });
});
