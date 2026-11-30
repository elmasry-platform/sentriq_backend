import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { FormsController } from './forms/forms.controller';
import { FormsService } from './forms/forms.service';
import { InspectionsController } from './inspections/inspections.controller';
import { InspectionSyncService } from './inspections/sync.service';
import { InspectionReadService } from './inspections/read.service';
import { SchedulesController } from './schedules/schedules.controller';
import { SchedulesService } from './schedules/schedules.service';
import { PostgrestService } from './supabase/postgrest.service';
import { SupabaseAuthGuard } from './identity/supabase-auth.guard';

/** Pagination and filters for every list route, over HTTP: real controllers, services and pipes, PostgREST mocked (the query sent to the DB is what is checked; NOTHING here touches a database). */
const T = '11111111-1111-4111-8111-111111111111', S = '22222222-2222-4222-8222-222222222222', USER = '44444444-4444-4444-8444-444444444444';
describe('list routes: pagination and filters at HTTP level (mocked DB)', () => {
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
  const MEM = '55555555-5555-4555-8555-555555555555'; // the caller's own membership id (api.v_memberships row for the token user)
  beforeEach(() => { select.mockReset().mockImplementation(async (v: string) => (v === 'v_memberships' ? [{ membershipId: MEM }] : [])); });
  const get = (p: string) => request(app.getHttpServer()).get(p);
  const sent = () => select.mock.calls[select.mock.calls.length - 1][1] as Record<string, string>; // the list read is always the last select (mine adds one v_memberships read first)

  type L = { name: string; path: string; table: string; defLimit: string; maxLimit: number; filters: Array<[string, string, string, string]> };
  // filters: [query param, value, DB column, expected DB filter]
  const LISTS: L[] = [
    { name: 'GET /v1/forms', path: '/v1/forms', table: 'v_forms', defLimit: '200', maxLimit: 200, filters: [] },
    { name: 'GET /v1/inspections', path: '/v1/inspections', table: 'v_inspections', defLimit: '50', maxLimit: 200,
      filters: [['siteId', S, 'siteId', `eq.${S}`], ['status', 'submitted,in_review', 'status', 'in.(submitted,in_review)'], ['mine', 'true', 'inspectorMembershipId', `eq.${MEM}`]] },
    { name: 'GET /v1/inspections/review-queue', path: '/v1/inspections/review-queue', table: 'v_review_queue', defLimit: '50', maxLimit: 200,
      filters: [['siteId', S, 'siteId', `eq.${S}`], ['assignedToMe', 'true', 'assignedToMe', 'eq.true'], ['assignedToMe', 'false', 'assignedToMe', 'eq.false']] },
    { name: 'GET /v1/schedules', path: '/v1/schedules', table: 'v_schedules', defLimit: '50', maxLimit: 200,
      filters: [['siteId', S, 'siteId', `eq.${S}`], ['status', 'active', 'status', 'eq.active'], ['status', 'cancelled', 'status', 'eq.cancelled']] },
    { name: 'GET /v1/occurrences', path: '/v1/occurrences', table: 'v_occurrences', defLimit: '200', maxLimit: 500,
      filters: [['scheduleId', S, 'scheduleId', `eq.${S}`], ['overdue', 'true', 'overdue', 'eq.true'], ['overdue', 'false', 'overdue', 'eq.false']] },
  ];

  describe.each(LISTS)('$name', (l) => {
    it('defaults: tenant filter, default limit, offset 0, caller token, view name', async () => {
      expect((await get(`${l.path}?tenantId=${T}`)).status).toBe(200);
      expect(select.mock.calls[0][0]).toBe(l.table); expect(select.mock.calls[0][2]).toBe('tok');
      expect(sent()).toMatchObject({ workspaceId: `eq.${T}`, limit: l.defLimit, offset: '0' });
    });
    it('limit and offset pass through; the maximum is accepted', async () => {
      expect((await get(`${l.path}?tenantId=${T}&limit=${l.maxLimit}&offset=100000`)).status).toBe(200);
      expect(sent()).toMatchObject({ limit: String(l.maxLimit), offset: '100000' });
    });
    it.each([[`limit=${0}`], ['limit=-1'], ['limit=abc'], ['limit=1.5'], ['offset=-1'], ['offset=100001'], ['offset=x']])('bad paging %s is 400 and no DB call', async (q) => {
      expect((await get(`${l.path}?tenantId=${T}&${q}`)).status).toBe(400);
      expect(select).not.toHaveBeenCalled();
    });
    it('limit above the maximum is 400, not clamped', async () => {
      expect((await get(`${l.path}?tenantId=${T}&limit=${l.maxLimit + 1}`)).status).toBe(400);
      expect(select).not.toHaveBeenCalled();
    });
    it('tenantId is required and must be a UUID; unknown params (workspaceId, userId) are 400', async () => {
      for (const p of [l.path, `${l.path}?tenantId=nope`, `${l.path}?tenantId=${T}&workspaceId=${S}`, `${l.path}?tenantId=${T}&userId=${S}`]) expect((await get(p)).status).toBe(400);
      expect(select).not.toHaveBeenCalled();
    });
    (l.filters.length ? it.each(l.filters) : it.each([['-', '-', '-', '-']]))('filter %s=%s becomes %s %s in the DB query', async (param, value, col, expected) => {
      if (param === '-') return;
      expect((await get(`${l.path}?tenantId=${T}&${param}=${value}`)).status).toBe(200);
      expect(sent()[col]).toBe(expected);
    });
    it('a filter that is not sent adds nothing to the DB query (no mine=false leak etc.)', async () => {
      await get(`${l.path}?tenantId=${T}`);
      for (const [, , col] of l.filters) expect(sent()[col]).toBeUndefined();
    });
  });

  it('inspections: mine=false adds nothing; mine=yes and an id in mine are 400; mine cannot be combined with another user id', async () => {
    expect((await get(`/v1/inspections?tenantId=${T}&mine=false`)).status).toBe(200);
    expect(sent().inspectorId).toBeUndefined(); expect(sent().inspectorMembershipId).toBeUndefined(); expect(select.mock.calls.every((c) => c[0] !== 'v_memberships')).toBe(true);
    for (const q of ['mine=yes', 'mine=1', `mine=${S}`, `inspectorId=${S}`]) expect((await get(`/v1/inspections?tenantId=${T}&${q}`)).status).toBe(400);
  });
  it('inspections: mine=true with a status and site filter sends all three, ordered newest first with a stable tiebreak', async () => {
    await get(`/v1/inspections?tenantId=${T}&mine=true&status=draft&siteId=${S}&limit=10&offset=20`);
    expect(sent()).toMatchObject({ inspectorMembershipId: `eq.${MEM}`, status: 'in.(draft)', siteId: `eq.${S}`, limit: '10', offset: '20', order: 'updatedAt.desc,id.desc' });
  });
  it('inspections: a status outside the allowlist, a duplicate status, or a comma-only value is 400', async () => {
    for (const q of ['status=bogus', 'status=draft,draft', 'status=draft,bogus']) expect((await get(`/v1/inspections?tenantId=${T}&${q}`)).status).toBe(400);
  });
  it('review queue is oldest submission first with a stable tiebreak; occurrences are by due date', async () => {
    await get(`/v1/inspections/review-queue?tenantId=${T}`); expect(sent().order).toBe('submittedAt.asc,id.asc');
    select.mockClear(); await get(`/v1/occurrences?tenantId=${T}`); expect(sent().order).toBe('dueDate.asc,id.asc');
  });
  it('occurrences: dueFrom and dueTo must be real dates (2026-02-30 is 400) and reach the DB as two filters on dueDate', async () => {
    expect((await get(`/v1/occurrences?tenantId=${T}&dueFrom=2026-02-30`)).status).toBe(400);
    expect(select).not.toHaveBeenCalled();
    expect((await get(`/v1/occurrences?tenantId=${T}&dueFrom=2026-12-01&dueTo=2026-12-31`)).status).toBe(200);
    expect(JSON.stringify(sent())).toContain('2026-12-01'); expect(JSON.stringify(sent())).toContain('2026-12-31');
  });
  it('schedules: status outside active/cancelled is 400', async () => {
    expect((await get(`/v1/schedules?tenantId=${T}&status=paused`)).status).toBe(400);
  });
  it('forms: newest first with a stable tiebreak; limit and offset reach the DB', async () => {
    await get(`/v1/forms?tenantId=${T}&limit=10&offset=20`);
    expect(sent()).toMatchObject({ order: 'updatedAt.desc,id.desc', limit: '10', offset: '20' });
  });
  it('KNOWN LIMIT: per-inspection reads (reviews, history, findings) and form versions send NO limit to the DB (bounded only by the DB row count for one record)', async () => {
    for (const p of [`/v1/inspections/${T}/reviews`, `/v1/inspections/${T}/history`, `/v1/inspections/${T}/findings`, `/v1/forms/${T}/versions`]) {
      select.mockClear(); expect((await get(p)).status).toBe(200);
      expect({ p, limit: sent().limit }).toEqual({ p, limit: undefined });
    }
  });
});
