import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { FormsController } from '../forms/forms.controller';
import { FormsService } from '../forms/forms.service';
import { InspectionsController } from './inspections.controller';
import { InspectionSyncService } from './sync.service';
import { InspectionReadService } from './read.service';
import { SchedulesController } from '../schedules/schedules.controller';
import { SchedulesService } from '../schedules/schedules.service';
import { PostgrestService } from '../supabase/postgrest.service';
import { SupabaseAuthGuard } from '../identity/supabase-auth.guard';

const T = '11111111-1111-4111-8111-111111111111', S = '22222222-2222-4222-8222-222222222222', USER = '44444444-4444-4444-8444-444444444444';
describe('keyset cursor on the inspection list and review queue, over HTTP (mocked DB)', () => {
  let app: INestApplication; const select = jest.fn();
  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      controllers: [FormsController, InspectionsController, SchedulesController],
      providers: [FormsService, InspectionReadService, SchedulesService, { provide: InspectionSyncService, useValue: {} }, { provide: PostgrestService, useValue: { select, rpcSingle: jest.fn().mockResolvedValue(true) } }],
    }).overrideGuard(SupabaseAuthGuard).useValue({ canActivate: (c: { switchToHttp: () => { getRequest: () => { accessToken?: string; authUser?: { id: string } } } }) => { const r = c.switchToHttp().getRequest(); r.accessToken = 'tok'; r.authUser = { id: USER }; return true; } }).compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });
  afterAll(async () => { await app.close(); });
  beforeEach(() => { select.mockReset().mockResolvedValue([]); });
  const get = (p: string) => request(app.getHttpServer()).get(p);
  const row = (n: number) => ({ id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, updatedAt: `2026-11-27T20:04:${String(10 + n).padStart(2, '0')}.945647+00:00`, submittedAt: `2026-11-27T20:04:${String(10 + n).padStart(2, '0')}.945647+00:00` });
  const sent = () => select.mock.calls[select.mock.calls.length - 1][1] as Record<string, string>;
  it.each([['/v1/inspections', 'v_inspections', 'updatedAt.desc,id.desc'], ['/v1/inspections/review-queue', 'v_review_queue', 'submittedAt.asc,id.asc']])('%s: a full page sets X-Next-Cursor, a short page does not, the body stays an array', async (path, view, order) => {
    select.mockResolvedValue([row(1), row(2), row(3)]);
    const full = await get(`${path}?tenantId=${T}&limit=3`);
    expect(full.status).toBe(200); expect(Array.isArray(full.body)).toBe(true); expect(full.body).toHaveLength(3);
    expect(full.headers['x-next-cursor']).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(select.mock.calls[0][0]).toBe(view); expect(sent().order).toBe(order); expect(sent().or).toBeUndefined();
    select.mockResolvedValue([row(1), row(2)]);
    const short = await get(`${path}?tenantId=${T}&limit=3`);
    expect(short.headers['x-next-cursor']).toBeUndefined();
  });
  it('list: the cursor becomes a strict keyset filter and offset stays 0 (no OFFSET scan)', async () => {
    select.mockResolvedValue([row(1), row(2)]);
    const p1 = await get(`/v1/inspections?tenantId=${T}&siteId=${S}&limit=2`);
    const c = p1.headers['x-next-cursor'];
    select.mockClear(); select.mockResolvedValue([row(3)]);
    const p2 = await get(`/v1/inspections?tenantId=${T}&siteId=${S}&limit=2&cursor=${c}`);
    expect(p2.status).toBe(200);
    const [tie, older] = select.mock.calls.map((c) => c[1] as Record<string, string>);
    // the old single OR predicate is sent as two plain range queries: the rest of the cursor's updatedAt group, then older rows (only when the page is not yet full)
    expect(tie).toMatchObject({ workspaceId: `eq.${T}`, siteId: `eq.${S}`, limit: '2', offset: '0', order: 'updatedAt.desc,id.desc', updatedAt: `eq.${row(2).updatedAt}`, id: `lt.${row(2).id}` });
    expect(older).toMatchObject({ workspaceId: `eq.${T}`, siteId: `eq.${S}`, limit: '1', offset: '0', order: 'updatedAt.desc,id.desc', updatedAt: `lt.${row(2).updatedAt}` });
    expect(tie.or).toBeUndefined(); expect(older.or).toBeUndefined();
  });
  it('queue: the cursor becomes an ascending keyset filter that keeps null submittedAt rows last', async () => {
    select.mockResolvedValue([row(1), row(2)]);
    const c = (await get(`/v1/inspections/review-queue?tenantId=${T}&limit=2`)).headers['x-next-cursor'];
    select.mockClear(); select.mockResolvedValue([]);
    await get(`/v1/inspections/review-queue?tenantId=${T}&limit=2&cursor=${c}`);
    expect(sent().or).toBe(`(submittedAt.gt.${row(2).submittedAt},and(submittedAt.eq.${row(2).submittedAt},id.gt.${row(2).id}),submittedAt.is.null)`);
    select.mockClear(); select.mockResolvedValue([{ id: row(5).id, submittedAt: null }, { id: row(6).id, submittedAt: null }]);
    const n = await get(`/v1/inspections/review-queue?tenantId=${T}&limit=2`);
    select.mockClear(); select.mockResolvedValue([]);
    await get(`/v1/inspections/review-queue?tenantId=${T}&limit=2&cursor=${n.headers['x-next-cursor']}`);
    expect(sent().and).toBe(`(submittedAt.is.null,id.gt.${row(6).id})`); expect(sent().or).toBeUndefined();
  });
  it('a bad, forged or wrong-route cursor is 400 and never reaches the DB; cursor with offset is 400', async () => {
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const inj = enc({ k: 'l', t: '2026-11-27T20:04:11+00:00),id.gt.0', i: row(1).id });
    const wrongKind = enc({ k: 'q', t: row(1).updatedAt, i: row(1).id });
    const nullList = enc({ k: 'l', t: null, i: row(1).id });
    const badId = enc({ k: 'l', t: row(1).updatedAt, i: 'x),or(a.eq.1' });
    for (const c of ['not-base64!', 'e30', inj, wrongKind, nullList, badId, 'A'.repeat(401)]) {
      expect((await get(`/v1/inspections?tenantId=${T}&cursor=${c}`)).status).toBe(400);
    }
    const good = enc({ k: 'l', t: row(1).updatedAt, i: row(1).id });
    const both = await get(`/v1/inspections?tenantId=${T}&cursor=${good}&offset=0`);
    expect(both.status).toBe(400); expect(both.body).toMatchObject({ code: 'cursor_with_offset' });
    expect(select).not.toHaveBeenCalled();
    const bad = await get(`/v1/inspections?tenantId=${T}&cursor=${inj}`);
    expect(bad.body).toMatchObject({ code: 'invalid_cursor' });
  });
  it('walking all pages with the cursor returns every row once, in order, with no overlap (fake table of 7 rows)', async () => {
    const all = [7, 6, 5, 4, 3, 2, 1].map(row); // updatedAt desc
    select.mockImplementation(async (_v: string, q: Record<string, string>) => {
      let rows = all;
      if (q.updatedAt?.startsWith('eq.')) rows = rows.filter((r) => r.updatedAt === q.updatedAt.slice(3));
      if (q.updatedAt?.startsWith('lt.')) rows = rows.filter((r) => r.updatedAt < q.updatedAt.slice(3));
      if (q.id?.startsWith('lt.')) rows = rows.filter((r) => r.id < q.id.slice(3));
      return rows.slice(0, Number(q.limit));
    });
    const seen: string[] = []; let cur: string | undefined;
    for (let n = 0; n < 10; n++) {
      const r = await get(`/v1/inspections?tenantId=${T}&limit=3${cur ? `&cursor=${cur}` : ''}`);
      seen.push(...r.body.map((x: { id: string }) => x.id)); cur = r.headers['x-next-cursor'];
      if (!cur) break;
    }
    expect(seen).toEqual(all.map((r) => r.id));
  });
  it('list: status, mine and siteId filters stay on every page together with the cursor (same keys as page 1, plus or)', async () => {
    const MEM = '55555555-5555-4555-8555-555555555555';
    const answer = (rows: unknown[]) => select.mockImplementation(async (v: string) => (v === 'v_memberships' ? [{ membershipId: MEM }] : rows));
    answer([row(1), row(2)]);
    const q = `tenantId=${T}&siteId=${S}&mine=true&status=submitted&status=approved&limit=2`;
    const p1 = await get(`/v1/inspections?${q}`);
    const first = { ...sent() };
    expect(first).toMatchObject({ inspectorMembershipId: `eq.${MEM}` });
    expect(first.status).toMatch(/^in\.\(/); expect(first.or).toBeUndefined();
    select.mockClear(); answer([]);
    await get(`/v1/inspections?${q}&cursor=${p1.headers['x-next-cursor']}`);
    const [tie, older] = select.mock.calls.filter((c) => c[0] === 'v_inspections').map((c) => c[1] as Record<string, string>);
    const strip = ({ updatedAt, id, ...r }: Record<string, string>) => { void updatedAt; void id; return r; };
    expect(tie.updatedAt).toBe(`eq.${row(2).updatedAt}`); expect(tie.id).toBe(`lt.${row(2).id}`);
    expect(older.updatedAt).toBe(`lt.${row(2).updatedAt}`); expect(older.id).toBeUndefined();
    expect(strip(tie)).toEqual({ ...first, offset: '0' }); // same tenant, site, status and mine filters on both
    expect(strip(older)).toEqual({ ...first, offset: '0', limit: '2' });
  });
  it('status+cursor: status is its own key (in.(...)), the cursor uses only or, so the two never share a key', async () => {
    select.mockResolvedValue([row(1), row(2)]);
    const p1 = await get(`/v1/inspections?tenantId=${T}&status=submitted&limit=2`);
    select.mockClear(); select.mockResolvedValue([]);
    await get(`/v1/inspections?tenantId=${T}&status=submitted&limit=2&cursor=${p1.headers['x-next-cursor']}`);
    expect(sent().status).toBe('in.(submitted)'); expect(Object.keys(sent()).sort()).toEqual(['limit', 'offset', 'order', 'select', 'status', 'updatedAt', 'workspaceId']);
  });
  it('queue: assignedToMe and siteId stay on every page together with the cursor', async () => {
    select.mockResolvedValue([row(1), row(2)]);
    const q = `tenantId=${T}&siteId=${S}&assignedToMe=true&limit=2`;
    const p1 = await get(`/v1/inspections/review-queue?${q}`);
    const first = { ...sent() }; expect(first.assignedToMe).toBe('eq.true');
    select.mockClear(); select.mockResolvedValue([]);
    await get(`/v1/inspections/review-queue?${q}&cursor=${p1.headers['x-next-cursor']}`);
    const { or, ...rest } = sent(); expect(or).toContain('submittedAt.gt.'); expect(rest).toEqual({ ...first, offset: '0' });
  });
  it('a cursor from the queue is refused on the list and the other way round', async () => {
    select.mockResolvedValue([row(1), row(2)]);
    const qc = (await get(`/v1/inspections/review-queue?tenantId=${T}&limit=2`)).headers['x-next-cursor'];
    const lc = (await get(`/v1/inspections?tenantId=${T}&limit=2`)).headers['x-next-cursor'];
    select.mockClear();
    expect((await get(`/v1/inspections?tenantId=${T}&cursor=${qc}`)).status).toBe(400);
    expect((await get(`/v1/inspections/review-queue?tenantId=${T}&cursor=${lc}`)).status).toBe(400);
    expect(select).not.toHaveBeenCalled();
  });
});
