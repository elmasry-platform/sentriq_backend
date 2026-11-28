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

/** DB error name -> HTTP status and body code, through real controllers, services, global pipes and exception handling. PostgREST is mocked: NOTHING here touches a database, and the names are the ones in DE's files, not observed on TEST. */
const U = '11111111-1111-4111-8111-111111111111', V = '22222222-2222-4222-8222-222222222222', W = '33333333-3333-4333-8333-333333333333';
type Route = { name: string; method: 'post' | 'put'; path: string; body: Record<string, unknown> };
const REVIEW: Route = { name: 'review', method: 'post', path: `/v1/inspections/${U}/review`, body: { expectedRevision: 1, decision: 'approve' } };
const REASSIGN: Route = { name: 'reassign', method: 'post', path: `/v1/inspections/${U}/reassign`, body: { expectedRevision: 1, membershipId: V } };
const RESUBMIT: Route = { name: 'resubmit', method: 'post', path: `/v1/inspections/${U}/resubmit`, body: { expectedRevision: 1, reply: 'fixed' } };
const APPROVE: Route = { name: 'form approve', method: 'post', path: `/v1/forms/${U}/approve`, body: { expectedRevision: 1 } };
const INTENT: Route = { name: 'evidence intent', method: 'post', path: '/v1/evidence/intents', body: { tenantId: U, clientEvidenceId: V, inspectionId: W, questionId: 'q1', fileName: 'a.jpg', mimeType: 'image/jpeg', bytes: 1000, sha256: 'a'.repeat(64) } };
const CONFIRM: Route = { name: 'evidence confirm', method: 'post', path: `/v1/evidence/${U}/confirm`, body: { sha256: 'a'.repeat(64) } };
const SCHED_CANCEL: Route = { name: 'schedule cancel', method: 'post', path: `/v1/schedules/${U}/cancel`, body: { expectedRevision: 1, reason: 'site closed' } };
const SCHED_CREATE: Route = { name: 'schedule create', method: 'post', path: '/v1/schedules', body: { tenantId: U, siteId: U, templateId: U, title: 't', frequency: 'daily', startDate: '2026-12-01', timezone: 'Africa/Cairo', dueAfterDays: 1, inspectorMembershipId: V } };
const SYNC: Route = { name: 'sync', method: 'post', path: '/v1/inspections/sync', body: { tenantId: U, ops: [{ clientOpId: V, op: 'start', inspectionId: W, templateId: U, siteId: U, title: 'Daily', payload: {} }] } };

// [route, DB message, SQLSTATE, DB http status, expected HTTP status, expected body code]
const CASES: Array<[Route, string, string, number, number, string]> = [
  [SCHED_CREATE, 'reviewer_same_as_inspector', '22023', 400, 422, 'reviewer_same_as_inspector'],
  [INTENT, 'evidence_target_missing', 'P0002', 404, 404, 'evidence_target_missing'],
  [INTENT, 'insufficient_privilege', '42501', 403, 403, 'forbidden'],
  [SYNC, 'payload_too_large', '22023', 400, 413, 'payload_too_large'],
  [REVIEW, 'inspection_not_found', 'P0002', 404, 404, 'inspection_not_found'],
  [REVIEW, 'inspection_revision_conflict', 'P0409', 409, 409, 'inspection_revision_conflict'],
  [REVIEW, 'inspection_not_reviewable', '23514', 409, 409, 'inspection_not_reviewable'],
  [REVIEW, 'self_review_not_allowed', '42501', 403, 403, 'self_review_not_allowed'],
  [REVIEW, 'reason_too_short', '22023', 400, 422, 'reason_too_short'],
  [REASSIGN, 'cannot_reassign_own_inspection', '42501', 403, 403, 'cannot_reassign_own_inspection'],
  [REASSIGN, 'inspector_unchanged', '23514', 409, 409, 'inspector_unchanged'],
  [REASSIGN, 'inspector_no_site_access', '22023', 400, 422, 'inspector_no_site_access'],
  [RESUBMIT, 'reply_required_when_unchanged', '22023', 400, 422, 'reply_required_when_unchanged'],
  [APPROVE, 'form_approver_must_differ_from_author', '42501', 403, 403, 'form_approver_must_differ_from_author'],
  [APPROVE, 'form_revision_conflict', 'P0409', 409, 409, 'form_revision_conflict'],
  [APPROVE, 'form_locked_in_approval', '23514', 423, 423, 'form_locked_in_approval'],
  [CONFIRM, 'evidence_not_pending', '23514', 409, 409, 'evidence_not_pending'],
  [CONFIRM, 'evidence_not_found', 'P0002', 404, 404, 'evidence_not_found'],
  [SCHED_CANCEL, 'schedule_revision_conflict', 'P0409', 409, 409, 'schedule_revision_conflict'],
  [SCHED_CANCEL, 'schedule_not_found', 'P0002', 404, 404, 'schedule_not_found'],
  [SCHED_CANCEL, 'schedule_already_cancelled', '23514', 409, 409, 'schedule_already_cancelled'],
  [SCHED_CREATE, 'template_not_published', '22023', 400, 422, 'template_not_published'],
  // lock timeout is retryable, any unknown DB name is a Backend 502 and never leaks the DB text
  [REVIEW, 'canceling statement due to lock timeout', '55P03', 400, 503, 'busy_retry'],
  [SCHED_CANCEL, 'some_new_db_error_name', 'XX000', 500, 502, ''],
];

describe('DB error names to HTTP statuses (real controllers, services, pipes; PostgREST mocked)', () => {
  let app: INestApplication;
  const rpc = jest.fn(); const select = jest.fn();
  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      controllers: [FormsController, InspectionsController, ReviewsController, EvidenceController, SchedulesController],
      providers: [FormsService, InspectionSyncService, InspectionReadService, ReviewsService, EvidenceService, SchedulesService,
        { provide: PostgrestService, useValue: { rpc, select } }, { provide: StorageService, useValue: {} }],
    }).overrideGuard(SupabaseAuthGuard).useValue({ canActivate: (c: { switchToHttp: () => { getRequest: () => { accessToken?: string; authUser?: { id: string } } } }) => { const r = c.switchToHttp().getRequest(); r.accessToken = 'user-token'; r.authUser = { id: U }; return true; } }).compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });
  afterAll(async () => { await app.close(); });
  beforeEach(() => { rpc.mockReset(); select.mockReset(); });

  it.each(CASES.map((c) => [c[0].name, c[1], c[4], ...c] as const))('%s: DB "%s" becomes HTTP %i', async (_n, _m, _h, route, message, sqlstate, dbStatus, httpStatus, code) => {
    rpc.mockRejectedValue(new PostgrestError(dbStatus, sqlstate, message));
    const r = await request(app.getHttpServer())[route.method](route.path).send(route.body);
    expect({ route: route.name, message, status: r.status }).toEqual({ route: route.name, message, status: httpStatus });
    if (code) expect(r.body).toMatchObject({ code });
    // the DB's own text never reaches the client for an unmapped name
    if (httpStatus === 502) expect(JSON.stringify(r.body)).not.toContain(message);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0][rpc.mock.calls[0].length - 1]).toBe('user-token');
  });

  it('form_approver_must_differ_from_author passes the DB hint as message and keeps the code', async () => {
    rpc.mockRejectedValue(Object.assign(new PostgrestError(403, '42501', 'form_approver_must_differ_from_author'), { hint: 'Ask another approver.' }));
    const r = await request(app.getHttpServer()).post(APPROVE.path).send(APPROVE.body);
    expect(r.status).toBe(403); expect(r.body).toMatchObject({ code: 'form_approver_must_differ_from_author', message: 'Ask another approver.' });
  });
  it('a 42501 raised under any message the Backend does not know is a plain 403 forbidden', async () => {
    rpc.mockRejectedValue(new PostgrestError(403, '42501', 'something_unmapped'));
    for (const route of [REVIEW, INTENT, SCHED_CANCEL, APPROVE]) {
      const r = await request(app.getHttpServer())[route.method](route.path).send(route.body);
      expect({ n: route.name, s: r.status, c: r.body.code }).toEqual({ n: route.name, s: 403, c: 'forbidden' });
    }
  });
});
