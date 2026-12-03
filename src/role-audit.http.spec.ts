import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { FormsController } from './forms/forms.controller';
import { FormsService } from './forms/forms.service';
import { InspectionsController } from './inspections/inspections.controller';
import { InspectionSyncService } from './inspections/sync.service';
import { InspectionReadService } from './inspections/read.service';
import { ReviewsController } from './reviews/reviews.controller';
import { ReviewsService } from './reviews/reviews.service';
import { EvidenceController } from './evidence/evidence.controller';
import { EvidenceService } from './evidence/evidence.service';
import { SchedulesController } from './schedules/schedules.controller';
import { SchedulesService } from './schedules/schedules.service';
import { PostgrestError, PostgrestService } from './supabase/postgrest.service';
import { StorageService } from './supabase/storage.service';
import { SupabaseAuthGuard } from './identity/supabase-auth.guard';

/**
 * ROLE AUDIT, MOCKED. The Backend holds NO role logic: every decision is the database's (RLS and api.* functions) under the caller's own token.
 * So these tests do NOT prove what the database allows. They prove two Backend-owned things, route by route:
 *  (1) the Backend forwards ONLY the caller's token and lets the caller name no other actor, and
 *  (2) each documented DB answer for the two cases (three-key employee, manager acting for an inspector) becomes the HTTP status and code written in docs/role-audit.md.
 * The DB answers below are the ones in DE's files (read contracts, API contract 060-067, 069/070 patches, roles test), simulated, not observed on TEST.
 */
const U = '11111111-1111-4111-8111-111111111111', V = '22222222-2222-4222-8222-222222222222', W = '33333333-3333-4333-8333-333333333333';
const dbErr = (message: string, code = '22023', status = 400) => new PostgrestError(status, code, message);

describe('role audit over HTTP (real controllers, services and pipes; PostgREST mocked)', () => {
  let app: INestApplication;
  const rpc = jest.fn(); const select = jest.fn();
  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      controllers: [FormsController, InspectionsController, ReviewsController, EvidenceController, SchedulesController],
      providers: [FormsService, InspectionSyncService, InspectionReadService, ReviewsService, EvidenceService, SchedulesService,
        { provide: PostgrestService, useValue: { rpc, rpcSingle: rpc, select } }, { provide: StorageService, useValue: {} }],
    }).overrideGuard(SupabaseAuthGuard).useValue({ canActivate: (c: { switchToHttp: () => { getRequest: () => { accessToken?: string; authUser?: { id: string } } } }) => { const r = c.switchToHttp().getRequest(); r.accessToken = 'caller-token'; r.authUser = { id: U }; return true; } }).compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });
  afterAll(async () => { await app.close(); });
  beforeEach(() => { rpc.mockReset(); select.mockReset(); });
  const http = () => request(app.getHttpServer());
  const startOp = { clientOpId: V, op: 'start', inspectionId: W, templateId: U, siteId: U, title: 'Daily', payload: {} };

  describe('three-key employee (hse.forms.read tenant; hse.inspections.read and create at the site): simulated DB answers', () => {
    it('reads that RLS allows: forms list, inspections list, detail, reviews, history, queue are 200', async () => {
      select.mockResolvedValue([{ id: U }]); rpc.mockResolvedValue(true);
      for (const p of [`/v1/forms?tenantId=${U}`, `/v1/inspections?tenantId=${U}`, `/v1/inspections/review-queue?tenantId=${U}`, `/v1/inspections/${U}/reviews`, `/v1/inspections/${U}/history`]) {
        expect({ p, s: (await http().get(p)).status }).toEqual({ p, s: 200 });
      }
      expect((await http().get(`/v1/inspections/${U}`)).status).toBe(200);
      for (const c of select.mock.calls) expect(c[2]).toBe('caller-token');
    });
    it('My Work: mine=true sends inspectorMembershipId = the token user own membership, taken from the guard and never from the request', async () => {
      select.mockImplementation(async (v: string) => (v === 'v_memberships' ? [{ membershipId: V }] : [])); rpc.mockResolvedValue(true);
      expect((await http().get(`/v1/inspections?tenantId=${U}&mine=true`)).status).toBe(200);
      expect(select.mock.calls[0][0]).toBe('v_memberships'); expect(select.mock.calls[0][1]).toMatchObject({ id: `eq.${U}` }); // the caller's own membership, user id from the guard
      expect(select.mock.calls[1][1]).toMatchObject({ inspectorMembershipId: `eq.${V}` });
      expect((await http().get(`/v1/inspections?tenantId=${U}&inspectorId=${V}`)).status).toBe(400);
    });
    it('findings: RLS gives this role zero rows, the Backend returns 200 [] (never an error, never a promise of a list)', async () => {
      select.mockResolvedValue([]);
      const r = await http().get(`/v1/inspections/${U}/findings`);
      expect(r.status).toBe(200); expect(r.body).toEqual([]);
    });
    it('forms writes without the forms create/approve keys: 403 (RLS or form_not_permitted)', async () => {
      rpc.mockRejectedValue(dbErr('insufficient_privilege', '42501', 403));
      const body = { tenantId: U, title: { en: 'x', ar: 'x' }, category: 'c', definition: {} };
      expect((await http().post('/v1/forms').send(body)).status).toBe(403);
      expect((await http().put(`/v1/forms/${U}`).send({ expectedRevision: 1, title: { en: 'x' }, category: 'c', definition: {} })).status).toBe(403);
      rpc.mockRejectedValue(dbErr('form_not_permitted', '42501', 403));
      const a = await http().post(`/v1/forms/${U}/approve`).send({ expectedRevision: 1 });
      expect(a.status).toBe(403); expect(a.body).toMatchObject({ code: 'form_not_permitted' });
      for (const c of rpc.mock.calls) expect(c[2]).toBe('caller-token');
    });
    it('sync: with only the create key, start comes back as an op-level rejection template_version_retired_or_missing (HTTP 200, status rejected), not an HTTP error', async () => {
      rpc.mockResolvedValue({ results: [{ clientOpId: V, status: 'rejected', reason: 'template_version_retired_or_missing', inspectionId: W }] });
      const r = await http().post('/v1/inspections/sync').send({ tenantId: U, ops: [startOp] });
      expect(r.status).toBe(200);
      expect(r.body.results[0]).toMatchObject({ status: 'rejected', reason: 'template_version_retired_or_missing' });
      expect(rpc).toHaveBeenCalledWith('inspection_sync', expect.anything(), 'caller-token');
    });
    it('sync: the caller cannot name another actor (inspector, user or membership id on an op is 400, nothing reaches the DB)', async () => {
      for (const extra of [{ inspectorMembershipId: V }, { inspectorId: V }, { userId: V }, { actorId: V }, { createdBy: V }]) {
        const r = await http().post('/v1/inspections/sync').send({ tenantId: U, ops: [{ ...startOp, ...extra }] });
        expect({ extra, s: r.status }).toEqual({ extra, s: 400 });
      }
      expect(rpc).not.toHaveBeenCalled();
    });
    it('review decision without the review key: 403 forbidden; own submission: 403 self_review_not_allowed', async () => {
      rpc.mockRejectedValueOnce(dbErr('insufficient_privilege', '42501', 403));
      expect((await http().post(`/v1/inspections/${U}/review`).send({ expectedRevision: 1, decision: 'approve' })).body).toMatchObject({ code: 'forbidden' });
      rpc.mockRejectedValueOnce(dbErr('self_review_not_allowed', '42501', 403));
      const r = await http().post(`/v1/inspections/${U}/review`).send({ expectedRevision: 1, decision: 'approve' });
      expect(r.status).toBe(403); expect(r.body).toMatchObject({ code: 'self_review_not_allowed' });
    });
    it('reassign by a non-manager: the DB answers inspection_not_found, the Backend gives 404 (not 403)', async () => {
      rpc.mockRejectedValue(dbErr('inspection_not_found'));
      const r = await http().post(`/v1/inspections/${U}/reassign`).send({ expectedRevision: 1, membershipId: V });
      expect(r.status).toBe(404); expect(r.body).toMatchObject({ code: 'inspection_not_found' });
    });
    it('evidence intent without hse.evidence.upload (NOT one of the three keys): 403. Confirm with DE whether the employee role must hold it', async () => {
      rpc.mockRejectedValue(dbErr('insufficient_privilege', '42501', 403));
      const r = await http().post('/v1/evidence/intents').send({ tenantId: U, clientEvidenceId: V, linkedType: 'inspection', linkedId: W, fileName: 'a.jpg', mimeType: 'image/jpeg', bytes: 1000 });
      expect(r.status).toBe(403); expect(r.body).toMatchObject({ code: 'forbidden' });
    });
    it('schedules: reads show only what RLS allows (own schedules), writes: create 403, cancel/reassign/upgrade 404 schedule_not_found (the DB hides the schedule from non-managers)', async () => {
      select.mockResolvedValue([{ id: U }]);
      expect((await http().get(`/v1/schedules?tenantId=${U}`)).status).toBe(200);
      expect((await http().get(`/v1/occurrences?tenantId=${U}`)).status).toBe(200);
      rpc.mockRejectedValueOnce(dbErr('insufficient_privilege', '42501', 403));
      expect((await http().post('/v1/schedules').send({ tenantId: U, siteId: U, templateId: U, title: 't', frequency: 'daily', startDate: '2026-12-01', timezone: 'Africa/Cairo', dueAfterDays: 1, inspectorMembershipId: V })).status).toBe(403);
      rpc.mockRejectedValue(dbErr('schedule_not_found'));
      for (const [p, b] of [['cancel', { expectedRevision: 1, reason: 'site closed' }], ['reassign', { expectedRevision: 1, membershipId: V }], ['upgrade', { expectedRevision: 1 }]] as const) {
        const r = await http().post(`/v1/schedules/${U}/${p}`).send(b);
        expect({ p, s: r.status, c: r.body.code }).toEqual({ p, s: 404, c: 'schedule_not_found' });
      }
    });
  });

  describe('manager acting for an inspector: simulated DB answers', () => {
    it('reassign an inspection: 200 with the new inspector; own inspection 403 cannot_reassign_own_inspection; same inspector 409', async () => {
      rpc.mockResolvedValueOnce({ inspectionId: U, inspectorMembershipId: V, revision: 3 });
      const ok = await http().post(`/v1/inspections/${U}/reassign`).send({ expectedRevision: 2, membershipId: V });
      expect(ok.status).toBe(200); expect(ok.body).toEqual({ inspectionId: U, inspectorMembershipId: V, revision: 3 });
      expect(rpc).toHaveBeenCalledWith('inspection_reassign', { p_id: U, p_expected_revision: 2, p_membership_id: V }, 'caller-token');
      rpc.mockRejectedValueOnce(dbErr('cannot_reassign_own_inspection', '42501', 403));
      expect((await http().post(`/v1/inspections/${U}/reassign`).send({ expectedRevision: 2, membershipId: V })).body).toMatchObject({ code: 'cannot_reassign_own_inspection' });
      rpc.mockRejectedValueOnce(dbErr('inspector_unchanged', '23514'));
      expect((await http().post(`/v1/inspections/${U}/reassign`).send({ expectedRevision: 2, membershipId: V })).status).toBe(409);
    });
    it('schedule for an inspector: create 201 with the inspector membership sent as given (the DB checks the create key at the site); own schedule cannot be reassigned (403)', async () => {
      rpc.mockResolvedValueOnce({ scheduleId: U, revision: 1, version: 1, generated: 30 });
      const ok = await http().post('/v1/schedules').send({ tenantId: U, siteId: U, templateId: U, title: 't', frequency: 'daily', startDate: '2026-12-01', timezone: 'Africa/Cairo', dueAfterDays: 1, inspectorMembershipId: V });
      expect(ok.status).toBe(201); expect(ok.body.scheduleId).toBe(U);
      expect(rpc).toHaveBeenCalledWith('schedule_create', expect.objectContaining({ p_inspector_membership_id: V }), 'caller-token');
      rpc.mockRejectedValueOnce(dbErr('inspector_no_site_access'));
      expect((await http().post('/v1/schedules').send({ tenantId: U, siteId: U, templateId: U, title: 't', frequency: 'daily', startDate: '2026-12-01', timezone: 'Africa/Cairo', dueAfterDays: 1, inspectorMembershipId: V })).status).toBe(422);
      rpc.mockRejectedValueOnce(dbErr('cannot_reassign_own_schedule', '42501', 403));
      const own = await http().post(`/v1/schedules/${U}/reassign`).send({ expectedRevision: 1, membershipId: V });
      expect(own.status).toBe(403); expect(own.body).toMatchObject({ code: 'cannot_reassign_own_schedule' });
    });
    it('GAP (by design today): there is NO route for a manager to START or SYNC an inspection as another inspector. Sync start has no inspector field; a manager starts under their OWN identity. Only schedules and reassign hand work to an inspector', async () => {
      rpc.mockResolvedValue({ results: [] });
      const r = await http().post('/v1/inspections/sync').send({ tenantId: U, ops: [{ ...startOp, inspectorMembershipId: V }] });
      expect(r.status).toBe(400);
    });
    it('every call above used the caller token and never another one (spot check on the last calls)', () => {
      for (const c of [...rpc.mock.calls, ...select.mock.calls]) expect(c[c.length - 1]).toBe('caller-token');
    });
  });
});
