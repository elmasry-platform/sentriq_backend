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
const INTENT: Route = { name: 'evidence intent', method: 'post', path: '/v1/evidence/intents', body: { tenantId: U, clientEvidenceId: V, linkedType: 'inspection', linkedId: W, fileName: 'a.jpg', mimeType: 'image/jpeg', bytes: 1000 } };
const CONFIRM: Route = { name: 'evidence confirm', method: 'post', path: `/v1/evidence/${U}/confirm`, body: { tenantId: U, sha256: 'a'.repeat(64) } };
const SCHED_CANCEL: Route = { name: 'schedule cancel', method: 'post', path: `/v1/schedules/${U}/cancel`, body: { expectedRevision: 1, reason: 'site closed' } };
const SCHED_CREATE: Route = { name: 'schedule create', method: 'post', path: '/v1/schedules', body: { tenantId: U, siteId: U, templateId: U, title: 't', frequency: 'daily', startDate: '2026-12-01', timezone: 'Africa/Cairo', dueAfterDays: 1, inspectorMembershipId: V } };
const SYNC: Route = { name: 'sync', method: 'post', path: '/v1/inspections/sync', body: { tenantId: U, ops: [{ clientOpId: V, op: 'start', inspectionId: W, templateId: U, siteId: U, title: 'Daily', payload: {} }] } };

// [route, DB message, SQLSTATE, DB http status, expected HTTP status, expected body code]
const CASES: Array<[Route, string, string, number, number, string]> = [
  [SCHED_CREATE, 'reviewer_same_as_inspector', '22023', 400, 422, 'reviewer_same_as_inspector'],
  [SCHED_CREATE, 'schedule_frequency_not_allowed', '22023', 400, 422, 'schedule_frequency_not_allowed'],
  [INTENT, 'inspection_cancelled', '23514', 400, 409, 'inspection_cancelled'],
  [INTENT, 'evidence_target_missing', 'P0002', 404, 404, 'evidence_target_missing'],
  [INTENT, 'insufficient_privilege', '42501', 403, 403, 'forbidden'],
  [SYNC, 'payload_too_large', '22023', 400, 413, 'payload_too_large'],
  [REVIEW, 'inspection_not_found', 'P0002', 404, 404, 'inspection_not_found'],
  [REVIEW, 'inspection_revision_conflict', 'P0409', 409, 409, 'inspection_revision_conflict'],
  [REVIEW, 'inspection_not_reviewable', '23514', 409, 409, 'inspection_not_reviewable'],
  [REVIEW, 'self_review_not_allowed', '42501', 403, 403, 'self_review_not_allowed'],
  [REVIEW, 'inspection_review_not_permitted', '42501', 403, 403, 'inspection_review_not_permitted'],
  [REVIEW, 'review_not_independent', '42501', 403, 403, 'review_not_independent'],
  [REVIEW, 'reason_too_short', '22023', 400, 422, 'reason_too_short'],
  [REASSIGN, 'cannot_reassign_own_inspection', '42501', 403, 403, 'cannot_reassign_own_inspection'],
  [REASSIGN, 'inspector_unchanged', '23514', 409, 409, 'inspector_unchanged'],
  [REASSIGN, 'inspector_no_site_access', '22023', 400, 422, 'inspector_no_site_access'],
  [RESUBMIT, 'evidence_ref_invalid', '22023', 400, 422, 'evidence_ref_invalid'],
  [RESUBMIT, 'evidence_ref_invalid', 'SY001', 400, 422, 'evidence_ref_invalid'],
  [RESUBMIT, 'evidence_ref_duplicate', '22023', 400, 422, 'evidence_ref_duplicate'],
  [RESUBMIT, 'evidence_ref_duplicate', 'SY001', 400, 422, 'evidence_ref_duplicate'],
  [RESUBMIT, 'no_independent_reviewer', '22023', 400, 409, 'no_independent_reviewer'],
  [RESUBMIT, 'resubmit_no_real_change', '22023', 400, 422, 'resubmit_no_real_change'],
  [RESUBMIT, 'resubmit_no_real_change', 'SY001', 400, 422, 'resubmit_no_real_change'],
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
  // DB 068 evidence names (status picks: 422 wrong content, 409 state, 413 one file over its limit)
  [CONFIRM, 'evidence_infected', '22023', 400, 422, 'evidence_infected'],
  [CONFIRM, 'evidence_hash_mismatch', '22023', 400, 422, 'evidence_hash_mismatch'],
  [CONFIRM, 'evidence_hash_invalid', '22023', 400, 422, 'evidence_hash_invalid'],
  [CONFIRM, 'evidence_content_mismatch', '22023', 400, 422, 'evidence_content_mismatch'],
  [CONFIRM, 'evidence_detected_mime_invalid', '22023', 400, 422, 'evidence_detected_mime_invalid'],
  [CONFIRM, 'evidence_object_mismatch', '22023', 400, 422, 'evidence_object_mismatch'],
  [INTENT, 'evidence_name_invalid', '22023', 400, 422, 'evidence_name_invalid'],
  [INTENT, 'evidence_type_blocked', '22023', 400, 422, 'evidence_type_blocked'],
  [INTENT, 'evidence_type_not_allowed', '22023', 400, 422, 'evidence_type_not_allowed'],
  [INTENT, 'evidence_size_invalid', '22023', 400, 422, 'evidence_size_invalid'],
  [INTENT, 'evidence_archive_refused', '22023', 400, 422, 'evidence_archive_refused'],
  [INTENT, 'evidence_mime_mismatch', '22023', 400, 422, 'evidence_mime_mismatch'],
  [INTENT, 'evidence_inspection_full', '22023', 400, 422, 'evidence_inspection_full'],
  [INTENT, 'evidence_inspection_bytes_exceeded', '22023', 400, 422, 'evidence_inspection_bytes_exceeded'],
  [INTENT, 'evidence_file_too_large', '22023', 400, 413, 'evidence_file_too_large'],
  [INTENT, 'evidence_photo_too_large', '22023', 400, 413, 'evidence_photo_too_large'],
  [CONFIRM, 'evidence_scan_required', '22023', 400, 409, 'evidence_scan_required'],
  [CONFIRM, 'evidence_scan_state_invalid', '22023', 400, 409, 'evidence_scan_state_invalid'],
  [CONFIRM, 'evidence_pending_expired', '22023', 400, 409, 'evidence_pending_expired'],
  [CONFIRM, 'evidence_object_missing', '22023', 400, 409, 'evidence_object_missing'],
  [CONFIRM, 'evidence_supersede_invalid', '22023', 400, 409, 'evidence_supersede_invalid'],
  [INTENT, 'evidence_request_id_reused', '22023', 400, 409, 'evidence_request_id_reused'],
  [CONFIRM, 'evidence_not_available', '22023', 400, 409, 'evidence_not_available'],
  [APPROVE, 'form_approve_not_permitted', '42501', 403, 403, 'form_approve_not_permitted'],
  [APPROVE, 'form_retire_not_permitted', '42501', 403, 403, 'form_retire_not_permitted'],
  [APPROVE, 'not_authenticated', '42501', 403, 403, 'forbidden'],
  [SYNC, 'inspection review is stale', '40001', 409, 409, 'inspection_revision_conflict'],
  [REVIEW, 'inspection review is stale', '40001', 409, 409, 'inspection_revision_conflict'],
  [REVIEW, 'inspection fields or transition are restricted', '42501', 403, 403, 'forbidden'],
  [REVIEW, 'invalid inspection workflow transition', '23514', 400, 502, ''],
  [SYNC, 'too_many_ops', '22023', 400, 502, ''],
  [APPROVE, 'form_status_unchanged', '23514', 400, 409, 'form_status_unchanged'],
  [APPROVE, 'form_unretire_not_permitted', '42501', 403, 403, 'form_unretire_not_permitted'],
  [APPROVE, 'form_unretire_version_mismatch', '23514', 400, 409, 'form_unretire_version_mismatch'],
  [APPROVE, 'form_locked_try_again', '55P03', 400, 503, 'busy_retry'],
  [REVIEW, 'inspection_not_permitted', '42501', 403, 403, 'forbidden'],
  [REVIEW, 'invalid_decision', '22023', 400, 502, ''],
  [REASSIGN, 'approved inspection is immutable', '23514', 400, 409, 'inspection_approved_immutable'],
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
