import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { InspectionReadService } from './read.service';
import { ListInspectionsQuery } from './read.dto';
import { PostgrestService } from '../supabase/postgrest.service';

// Mocked only (in-memory model, not TEST, not scratch). Equivalence of the two-range-query keyset with the reference predicate
// (updatedAt < t) OR (updatedAt = t AND id < i), on random tables with heavy ties, for many limits, over every page.
const T = '33333333-3333-4333-8333-333333333333';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
type R = { id: string; updatedAt: string; workspaceId: string; inspectorMembershipId: string };
const cmp = (a: R, b: R) => (a.updatedAt === b.updatedAt ? (a.id < b.id ? 1 : -1) : a.updatedAt < b.updatedAt ? 1 : -1);
let seed = 7; const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;

function table(n: number, groups: number): R[] {
  return Array.from({ length: n }, (_, k) => ({
    id: uuid(1 + Math.floor(rnd() * 1e9) * 0 + k * 7919 % 100003), // distinct, unordered ids
    updatedAt: `2026-11-30T${String(10 + Math.floor(rnd() * groups)).padStart(2, '0')}:00:00.000000+00:00`,
    workspaceId: T, inspectorMembershipId: rnd() < 0.8 ? 'mem-1' : 'mem-2',
  }));
}
function svcFor(rows: R[]) {
  const select = jest.fn().mockImplementation(async (view: string, q: Record<string, string>) => {
    if (view === 'v_memberships') return [{ membershipId: 'mem-1' }];
    let r = rows.filter((x) => `eq.${x.inspectorMembershipId}` === q.inspectorMembershipId).sort(cmp);
    if (q.updatedAt?.startsWith('eq.')) r = r.filter((x) => x.updatedAt === q.updatedAt.slice(3));
    if (q.updatedAt?.startsWith('lt.')) r = r.filter((x) => x.updatedAt < q.updatedAt.slice(3));
    if (q.id?.startsWith('lt.')) r = r.filter((x) => x.id < q.id.slice(3));
    return r.slice(Number(q.offset ?? 0), Number(q.offset ?? 0) + Number(q.limit));
  });
  return new InspectionReadService({ select, rpcSingle: jest.fn().mockResolvedValue(true) } as unknown as PostgrestService);
}
// Reference: one page after (t, i) under the single OR predicate.
const refPage = (rows: R[], limit: number, pos?: { t: string; i: string }) =>
  rows.filter((x) => x.inspectorMembershipId === 'mem-1').sort(cmp).filter((x) => !pos || x.updatedAt < pos.t || (x.updatedAt === pos.t && x.id < pos.i)).slice(0, limit);

describe('two-range keyset equals the single OR predicate (mocked model)', () => {
  it.each([[40, 2], [60, 3], [37, 1], [55, 30]])('table of %i rows, %i distinct updatedAt: every page, limits 1 to 9 and 50, same rows in the same order and same nextCursor presence', async (n, groups) => {
    const rows = table(n, groups);
    expect(new Set(rows.map((r) => r.id)).size).toBe(n);
    for (const limit of [1, 2, 3, 4, 5, 7, 9, 50]) {
      const svc = svcFor(rows); let cursor: string | undefined; let pos: { t: string; i: string } | undefined; let pages = 0;
      do {
        const p = await svc.listPage('tok', plainToInstance(ListInspectionsQuery, { tenantId: T, mine: true, limit, ...(cursor ? { cursor } : {}) }), 'user-1');
        const want = refPage(rows, limit, pos);
        expect((p.rows as R[]).map((r) => r.id)).toEqual(want.map((r) => r.id));
        expect(p.nextCursor !== null).toBe(want.length === limit);
        const last = want[want.length - 1]; pos = last ? { t: last.updatedAt, i: last.id } : undefined;
        cursor = p.nextCursor ?? undefined; pages++;
      } while (cursor && pages < 200);
    }
  });
});

describe('list cursor never carries a null or empty sort key into the range filters', () => {
  const { decodeCursor } = jest.requireActual('../common/keyset-cursor') as typeof import('../common/keyset-cursor');
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o), 'utf8').toString('base64url');
  it.each([[null], [''], [' '], ['null'], [undefined]])('t = %p is rejected with 400 invalid_cursor and no DB call is made', async (t) => {
    const raw = enc({ k: 'l', t, i: uuid(1) });
    expect(() => decodeCursor('list', raw)).toThrow(expect.objectContaining({ status: 400 }));
    const select = jest.fn();
    const svc = new InspectionReadService({ select, rpcSingle: jest.fn() } as unknown as PostgrestService);
    await expect(svc.listPage('tok', plainToInstance(ListInspectionsQuery, { tenantId: T, cursor: raw }), 'u')).rejects.toMatchObject({ status: 400 });
    expect(select).not.toHaveBeenCalled();
  });
});
