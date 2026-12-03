import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { InspectionReadService } from './read.service';
import { ListInspectionsQuery } from './read.dto';
import { PostgrestService } from '../supabase/postgrest.service';
import { encodeCursor } from '../common/keyset-cursor';

// Mocked only: an in-memory model of v_inspections that applies the same order and the keyset range filters the Backend sends. Not run on TEST or staging.
const T = '33333333-3333-4333-8333-333333333333';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TS = ['2026-11-30T10:00:00.000000+00:00', '2026-11-30T09:00:00.000000+00:00', '2026-11-30T08:00:00.000000+00:00'];
// 10 rows with many equal updatedAt values (ties) so the id tiebreak is exercised.
const ROWS = Array.from({ length: 10 }, (_, k) => ({ id: uuid(k + 1), updatedAt: TS[k % 3], workspaceId: T, inspectorMembershipId: k % 2 ? 'mem-1' : 'mem-2' }));

function model(opts: { memberships?: Array<{ membershipId: string }> } = {}) {
  const calls: Array<{ view: string; query: Record<string, string> }> = [];
  const select = jest.fn().mockImplementation(async (view: string, query: Record<string, string>) => {
    calls.push({ view, query });
    if (view === 'v_memberships') return opts.memberships ?? [{ membershipId: 'mem-1' }];
    let rows = ROWS.filter((r) => !query.inspectorMembershipId || `eq.${r.inspectorMembershipId}` === query.inspectorMembershipId);
    rows = [...rows].sort((a, b) => (a.updatedAt === b.updatedAt ? (a.id < b.id ? 1 : -1) : a.updatedAt < b.updatedAt ? 1 : -1));
    if (query.or) throw new Error('the single OR predicate is no longer sent');
    if (query.updatedAt?.startsWith('eq.')) rows = rows.filter((r) => r.updatedAt === query.updatedAt.slice(3));
    if (query.updatedAt?.startsWith('lt.')) rows = rows.filter((r) => r.updatedAt < query.updatedAt.slice(3));
    if (query.id?.startsWith('lt.')) rows = rows.filter((r) => r.id < query.id.slice(3));
    return rows.slice(Number(query.offset ?? 0), Number(query.offset ?? 0) + Number(query.limit));
  });
  const rpc = jest.fn().mockResolvedValue(true);
  return { svc: new InspectionReadService({ select, rpcSingle: rpc } as unknown as PostgrestService), select, calls };
}
const q = (o: Record<string, unknown>) => plainToInstance(ListInspectionsQuery, { tenantId: T, ...o });

async function walk(svc: InspectionReadService, o: Record<string, unknown>, user?: string) {
  const ids: string[] = []; let cursor: string | undefined; let pages = 0;
  do {
    const p = await svc.listPage('tok', q({ ...o, ...(cursor ? { cursor } : {}) }), user);
    ids.push(...(p.rows as Array<{ id: string }>).map((r) => r.id)); cursor = p.nextCursor ?? undefined; pages++;
  } while (cursor && pages < 20);
  return { ids, pages };
}

describe('keyset walk (mocked model, ties)', () => {
  it('walks all rows with no duplicate and no gap across ties, for limit 3, 4, 5 and 10 (exact multiple costs one extra empty page)', async () => {
    const all = [...ROWS].sort((a, b) => (a.updatedAt === b.updatedAt ? (a.id < b.id ? 1 : -1) : a.updatedAt < b.updatedAt ? 1 : -1)).map((r) => r.id);
    for (const limit of [3, 4, 5, 10]) {
      const { svc } = model(); const w = await walk(svc, { limit });
      expect(w.ids).toEqual(all); expect(new Set(w.ids).size).toBe(10);
      expect(w.pages).toBe(Math.floor(10 / limit) + 1); // 3->4 pages, 4->3, 5->3, 10->2
    }
  });
  it('mine walk returns exactly the caller rows, same set as the filtered model, with ties', async () => {
    const { svc } = model(); const w = await walk(svc, { limit: 2, mine: true }, 'user-1');
    expect(w.ids.sort()).toEqual(ROWS.filter((r) => r.inspectorMembershipId === 'mem-1').map((r) => r.id).sort());
  });
  it('every page of a walk carries the same filters; the cursor never replaces them', async () => {
    const { svc, calls } = model(); await walk(svc, { limit: 2, mine: true, status: 'draft,returned' }, 'user-1');
    const lists = calls.filter((c) => c.view === 'v_inspections');
    expect(lists.length).toBeGreaterThan(1);
    for (const c of lists) expect(c.query).toMatchObject({ workspaceId: `eq.${T}`, status: 'in.(draft,returned)', inspectorMembershipId: 'eq.mem-1', order: 'updatedAt.desc,id.desc' });
    for (const c of lists) expect(['1', '2']).toContain(c.query.limit); // the second (older rows) query asks only for what the first left
  });
  it('tampered cursors are 400 invalid_cursor and nothing reaches the DB', async () => {
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o), 'utf8').toString('base64url');
    const bad = [
      'not-base64!', '', enc('x'), enc({ k: 'q', t: TS[0], i: uuid(1) }), enc({ k: 'l', t: null, i: uuid(1) }), enc({ k: 'l', t: TS[0], i: 'x' }),
      enc({ k: 'l', t: '2026-11-30T10:00:00Z),id.gt.0', i: uuid(1) }), enc({ k: 'l', t: TS[0], i: `${uuid(1)},or(a.eq.1)` }), enc({ k: 'l', t: 5, i: uuid(1) }), 'A'.repeat(401),
    ];
    for (const c of bad) {
      const { svc, select } = model();
      await expect(svc.listPage('tok', q({ cursor: c }), 'user-1')).rejects.toMatchObject({ status: 400 });
      expect(select).not.toHaveBeenCalled();
    }
    const { svc } = model();
    await expect(svc.listPage('tok', q({ cursor: encodeCursor('list', { t: TS[0], i: uuid(1) }), offset: 5 }), 'user-1')).rejects.toMatchObject({ status: 400, response: { code: 'cursor_with_offset' } });
  });
  it('mine with no membership (no row, or a platform operator the restrictive policy hides) gives [] and never the other rows', async () => {
    for (const memberships of [[], [{ membershipId: '' }], [{}] as Array<{ membershipId: string }>]) {
      const { svc, calls } = model({ memberships });
      const p = await svc.listPage('tok', q({ mine: true }), 'user-1');
      expect(p).toEqual({ rows: [], nextCursor: null });
      expect(calls.some((c) => c.view === 'v_inspections')).toBe(false);
    }
  });
  it('replay: the cursor holds only a position (sort key and id), not a tenant or filters; used with other filters or another tenant it is accepted (no 400) and the query still carries the CURRENT tenant and filters, so RLS scope is unchanged', async () => {
    const c = encodeCursor('list', { t: TS[1], i: uuid(5) });
    const T2 = '55555555-5555-4555-8555-555555555555';
    const { svc, calls } = model();
    const p = await svc.listPage('tok', plainToInstance(ListInspectionsQuery, { tenantId: T2, status: 'approved', cursor: c, limit: 3 }), 'user-1');
    expect(Array.isArray(p.rows)).toBe(true);
    const sent = calls.filter((x) => x.view === 'v_inspections').map((x) => x.query);
    expect(sent.length).toBeGreaterThanOrEqual(1);
    for (const x of sent) expect(x).toMatchObject({ workspaceId: `eq.${T2}`, status: 'in.(approved)' });
    expect(sent[0].updatedAt).toContain(TS[1]); expect(Buffer.from(c, 'base64url').toString()).not.toContain(T2);
  });
});
