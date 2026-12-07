/**
 * Request and response types for the Backend routes, for the UI to COPY (no import from the Backend).
 * Read-route types come from DE's DB read contracts (DE read contracts). Source: the Backend DTO classes (the dto.ts file of each module under src) at the commit named below and DE's contract. Only fields that are verified are typed;
 * `unknown` means the response is the database's own JSON and its columns are not confirmed yet (read views: waiting on DE's column lists).
 * Status per route: see docs/api-contract-forms.md ("Route status vs the database"). Routes whose DB function is not on TEST are marked.
 * Evidence routes are NOT here: they change with DB 068 and stay spec only (docs/api-contract-forms.md, Evidence).
 * Auth: every route needs `Authorization: Bearer <user access token>`.
 */

export type Uuid = string;
/** ISO 8601 date-time WITH Z or an offset. Epoch numbers and zone-less strings are refused. */
export type IsoDateTimeWithZone = string;

/** Error body (NestJS). `code` is a stable machine name when present; map on `code` or `message`, never on the text of a human sentence. */
export interface ApiErrorBody { statusCode: number; message?: string | string[]; error?: string; code?: string }
/**
 * Whole-request failures: 400 validation (message is a list), 401, 403 forbidden, 404, 409 (code inspection_revision_conflict, form_revision_conflict),
 * 413 payload_too_large, 422 rule errors (DB names; 422 is a Backend-only status: the DB itself raises 22023 or 23514, the Backend picks the HTTP code), 502 database_error, 503 busy_retry (header Retry-After: 1; retry ONCE after a second).
 * A 409 conflict is never retried: refresh and decide.
 */

// ---- Capabilities (on TEST)
export interface AuthorizeRequest { tenantId: Uuid; permissionKey: string; action: string; siteId?: Uuid /* more optional fields exist in src/capabilities/dto.ts */ }
export interface AuthorizeResponse { allowed: boolean }
// GET /v1/me/capabilities?tenantId=  -> response shape: see src/capabilities (profile object); not retyped here.

// ---- Forms (on TEST, DB 057-059). Revisions start at 1.
export interface FormBody { title: Record<string, string>; category: string /* max 100 */; definition: Record<string, unknown>; languages?: string[] }
export interface CreateFormRequest extends FormBody { tenantId: Uuid }              // POST /v1/forms -> { id }
export interface SaveFormRequest extends FormBody { expectedRevision: number }      // PUT /v1/forms/:id
export interface SubmitFormRequest { expectedRevision: number; changeNote: string } // POST /v1/forms/:id/submit -> 204
export interface ApproveFormRequest { expectedRevision: number }                    // POST /v1/forms/:id/approve -> { version }
export interface ReturnFormRequest { expectedRevision: number; reason: string }     // POST /v1/forms/:id/return -> 204
export interface FormStatusRequest { expectedRevision: number; status: 'retired' | 'published' /* published = un-retire (DB 077 draft: same version row; History event summary.event = "unretired"); 'archived' and 'draft' are refused (400) by the API. Untested on a real DB */; reason?: string /* required to retire (DB rule) */ } // POST /v1/forms/:id/status -> 204
export interface CloneFormRequest { title?: Record<string, string> }               // POST /v1/forms/:id/clone -> { id }
export interface ValidateFormRequest { tenantId: Uuid; title: Record<string, string>; languages?: string[]; definition: Record<string, unknown> } // POST /v1/forms/validate

// ---- Inspection sync (POST /v1/inspections/sync). DB 061/067 NOT on TEST yet.
// Limits: 1 to 100 ops; findings op: at most 100 findings and 100 removals; body 1 MB; ops text over 900 KB gives 413 payload_too_large.
interface SyncOpBase { clientOpId: Uuid /* stable across retries, one per op */; inspectionId: Uuid; deviceNowAtSend?: IsoDateTimeWithZone; tenantId?: Uuid /* if set it must equal the batch tenantId */ }
export interface SyncStartOp extends SyncOpBase { op: 'start'; templateId: Uuid; siteId: Uuid; title?: string /* max 300 */ } // no expectedRevision
export interface SyncAnswersOp extends SyncOpBase { op: 'answers'; expectedRevision: number; answers: Array<{ questionId: string; value: unknown }> }
export interface SyncFinding { id: Uuid; questionId?: string; title: string /* 1-200 */; description?: string /* max 4000 */; priority: 'low' | 'medium' | 'high' | 'critical'; photoRefs?: Uuid[] /* Option A (BE-04): evidence UUIDs, max 10, verified for tenant/inspection/finding ownership via api.evidence_get_status */ }
export interface SyncFindingsOp extends SyncOpBase { op: 'findings'; expectedRevision: number; findings: SyncFinding[]; removeFindingIds?: Uuid[]; confirmHiddenQuestionIds?: string[] }
export interface SyncSubmitOp extends SyncOpBase { op: 'submit'; expectedRevision: number; confirmHiddenQuestionIds?: string[] }
export type SyncOp = SyncStartOp | SyncAnswersOp | SyncFindingsOp | SyncSubmitOp;
export interface SyncRequest { tenantId: Uuid; ops: SyncOp[] }
/** Revision chain (DE): start gives revision 1; send answers with expectedRevision 1 (-> 2), findings with 2 (-> 3), submit with 3 (-> 4). A rejected op does not move the revision. */
export interface SyncResultApplied {
  clientOpId: Uuid; inspectionId?: Uuid; status: 'applied' | 'duplicate'; revision?: number; version?: number; formVersionId?: Uuid; findingIds?: Uuid[]; removedFindingIds?: Uuid[];
  /** answers op: answers the DB dropped because the question is hidden by a rule (DB 067 line 139). Element shape not typed: not confirmed. */
  hidden?: unknown;
  /** submit op: hidden answers dropped at submit (DB 067 line 163). Element shape not typed: not confirmed. */
  dropped?: unknown;
}
export interface SyncResultRejected {
  clientOpId: Uuid; inspectionId?: Uuid; status: 'rejected';
  /** EXAMPLES, NOT A COMPLETE LIST: the DB raise text is open-ended, so the UI must treat an unknown reason as a generic rejection and show it as is.
   *  payload_mismatch, assignment_revoked, inspection_already_submitted, template_version_retired_or_missing, site_access_lost, validation_failed,
   *  evidence_missing, server_conflict, revision_conflict, inspection_returned, not_permitted, previous_op_rejected (shown after ANY earlier rejection: show the FIRST rejected reason), op_not_supported, op_malformed, server_no_result */
  reason: string;
  errors?: Array<{ code: string; question_id?: string; detail?: string }>;
}
export type SyncResult = SyncResultApplied | SyncResultRejected;
export interface SyncResponse { results: SyncResult[] } // HTTP 200, one result per op, request order

// ---- Reviews (POST /v1/inspections/:id/review and /resubmit). DB 062 NOT on TEST yet.
export interface ReviewDecisionRequest { expectedRevision: number; decision: 'approve' | 'return'; reason?: string /* min 5 chars; required for return */; flaggedQuestionIds?: string[] /* max 300, only with return */ }
export interface ResubmitRequest { expectedRevision: number; reply?: string /* max 2000; an optional note (DB 076 draft); nothing changed = 422 resubmit_no_real_change */ }
// Errors: 409 inspection_revision_conflict, 409 inspection_not_returned, 409 inspection_not_reviewable, 404 inspection_not_found, 403 self_review_not_allowed.
// Responses: the DB's JSON (unverified until 062 is on TEST).

// ---- Reassign (POST /v1/inspections/:id/reassign). DB 062 NOT on TEST yet. Allowed from draft or returned only; caller must be a company manager.
export interface ReassignRequest { expectedRevision: number; membershipId: Uuid /* a MEMBERSHIP id, not a user id */ }
export interface ReassignResponse { inspectionId: Uuid; inspectorMembershipId: Uuid; revision: number /* the new revision */ }
// Errors: 404 inspection_not_found, 409 inspection_revision_conflict, 409 inspection_approved_immutable, 409 inspection_not_reassignable, 409 inspector_unchanged,
// 403 cannot_reassign_own_inspection, 422 inspector_not_in_tenant, 422 inspector_no_site_access. (HTTP codes are the Backend's choice.)

// ---- Read routes (thin views; the caller's own row level security decides every row). Types from the DB read contracts (DE files).
// Paging: limit 1..200 (default 50), offset >= 0. Sort is fixed by the Backend. An invisible row and a missing row look the same (404 or an empty list).
export type InspectionStatus = 'draft' | 'submitted' | 'in_review' | 'returned' | 'approved';
export type ReviewStage = 'reviewer_1' | 'reviewer_2' | 'final_reviewer';
/** GET /v1/inspections?tenantId=&siteId=&status=submitted,in_review&limit=&offset=  (newest updated first). No `answers` in the list. */
export interface InspectionListItem {
  id: Uuid; workspaceId: Uuid; siteId: Uuid; templateId: Uuid; templateVersion: number; title: string;
  inspectorId: Uuid | null; inspectorMembershipId: Uuid; status: InspectionStatus; currentStage: ReviewStage | null;
  revision: number; createdAt: string; submittedAt: string | null; updatedAt: string;
}
/** GET /v1/inspections/:id  (full row; `answers` can be large). Not in the view: form_version_id, the template definition, answers_snapshot, finding and evidence counts. */
export interface InspectionDetail extends InspectionListItem { answers: Array<{ questionId: string; value: unknown }> }
/** GET /v1/inspections/:id/reviews (oldest first). */
export interface InspectionReview { id: Uuid; workspaceId: Uuid; inspectionId: Uuid; stage: ReviewStage; decision: 'approved' | 'returned'; actorId: Uuid; reason: string | null; revision: number; at: string; flaggedQuestionIds?: string[] /* DB 070 only; absent before it. The return's flagged questions */ }
/** GET /v1/inspections/:id/history (oldest first by createdAt). EXISTS ONLY AFTER DB 062. Note snake_case tenant_id, unlike the other views. */
export interface InspectionHistoryEvent {
  id: Uuid; tenant_id: Uuid; inspectionId: Uuid; event: 'submitted' | 'stage_approved' | 'approved' | 'returned' | 'resubmitted' | 'reassigned'; revision: number;
  actorUserId: Uuid | null; previousStage: ReviewStage | null; nextStage: ReviewStage | null; reason: string | null;
  changedQuestionIds: string[]; flaggedQuestionIds: string[]; noChange: boolean; resumed: boolean; forcedReview: boolean;
  fromMembershipId: Uuid | null; toMembershipId: Uuid | null; createdAt: string;
}
/** GET /v1/inspections/:id/findings (oldest first). INSPECTORS WITHOUT findings.manage/read GET AN EMPTY LIST even for their own findings: keep findings from the sync result, do not rely on this route. Needs findings.read or findings.manage; after DB 070 a holder of the review key also reads the findings of the inspections they can review (until 070 is applied that reviewer sees zero). photoRefs (Uuid[], Option A evidence IDs) exists only after DB 070. */
export interface InspectionFinding { id: Uuid; workspaceId: Uuid; siteId: Uuid; inspectionId: Uuid; questionId: string | null; title: string; description: string | null; priority: 'low' | 'medium' | 'high' | 'critical'; status: 'open' | 'action_created' | 'resolved'; createdAt: string; photoRefs?: Uuid[] /* DB 070 only */ }
// Review queue: before DB 070 use GET /v1/inspections?status=submitted,in_review (RLS limits a reviewer to the stages they hold). The 070 queue is typed at the end of this file.

// ---- Evidence discard (POST /v1/evidence/:id/discard, 204). DB 068, spec only.
export interface EvidenceDiscardRequest { tenantId: Uuid }
// Errors: 409 evidence_not_pending, 403 forbidden (not the uploader and unknown id give the same answer). Does NOT delete the stored object (no cleanup owner yet).

// Evidence intent error (DB 068): 404 evidence_target_missing (the inspection is gone).
// ---- Not typed yet (no verified source): evidence intent/confirm/download (change with DB 068). Schedules: typed at the end of this file (DB 069 draft).
export type UnverifiedResponse = unknown;

// ---- Review queue (GET /v1/inspections/review-queue?tenantId=&siteId=&assignedToMe=&limit=&offset=). DB 070 is a LOCAL DRAFT: NOT on TEST. Oldest submission first.
/** assignedToMe = "I hold the review key" (a stage key holder sees every inspection at that stage). The queue also lists the reader's OWN submissions and the DB refuses their
 *  decision (403 self_review_not_allowed): do not offer Approve/Return on a row where inspectorMembershipId is the reader's own membership. There is no "overdue": only waitingHours. */
export interface ReviewQueueItem {
  id: Uuid; workspaceId: Uuid; siteId: Uuid; templateId: Uuid; templateTitle: unknown /* jsonb, as stored (may be a localized object) */; title: string;
  status: InspectionStatus; currentStage: ReviewStage | null; inspectorMembershipId: Uuid; revision: number; submittedAt: string | null; waitingHours: number /* int */; assignedToMe: boolean;
}

// ---- Schedules (DB 069, DE draft v3, LOCAL: NOT on TEST; routes answer 502 database_error there). Tenant managers only (the DB decides); an inspector may READ their own schedules.
/** POST /v1/schedules -> 201 ScheduleCreateResponse. Pins the LATEST published version at creation; the DB generates 30 days of draft inspections at once. */
export interface ScheduleCreateRequest {
  tenantId: Uuid; siteId: Uuid; templateId: Uuid; title: string /* 1-200 */; frequency: 'daily' | 'weekly' | 'monthly' /* 'yearly' is refused (400) on create until approved; the read type below still shows existing yearly rows */; interval?: number /* 1-52, default 1 */;
  startDate: string /* YYYY-MM-DD, local date in timezone, not in the past */; endDate?: string; timezone: string /* IANA, e.g. Africa/Cairo */; dueAfterDays: number /* 0-365 */;
  inspectorMembershipId: Uuid /* a MEMBERSHIP id */; reviewerMembershipId?: Uuid /* stored only, not used for routing yet */;
}
export interface ScheduleCreateResponse { scheduleId: Uuid; revision: number; version: number; generated: number /* occurrences now existing */ }
/** POST /v1/schedules/:id/cancel (200). Removes untouched FUTURE drafts only; touched drafts stay. */
export interface ScheduleCancelRequest { expectedRevision: number; reason: string /* min 5 non-space chars */ }
export interface ScheduleCancelResponse { scheduleId: Uuid; revision: number; cancelledDrafts: number /* DB 074 draft; the old removedDrafts key is gone (stack22) */ }
/** POST /v1/schedules/:id/reassign (200). Moves untouched future drafts to the new inspector. A manager who is the current inspector cannot reassign their own schedule. */
export interface ScheduleReassignRequest { expectedRevision: number; membershipId: Uuid }
export interface ScheduleReassignResponse { scheduleId: Uuid; revision: number; reassignedDrafts: number }
/** POST /v1/schedules/:id/upgrade (200). Pins NEW occurrences to the latest published version; existing ones keep theirs. */
export interface ScheduleUpgradeRequest { expectedRevision: number }
export interface ScheduleUpgradeResponse { scheduleId: Uuid; revision: number; version: number }
// Errors: 404 schedule_not_found; 409 schedule_revision_conflict (reload, never auto-retry), schedule_already_cancelled, inspector_unchanged, schedule_version_unchanged;
// 403 forbidden, cannot_reassign_own_schedule; 422 template_not_published, template_retired, reason_too_short, inspector_no_site_access, reviewer_not_in_tenant, reviewer_same_as_inspector (create and reassign),
// schedule_timezone_invalid, schedule_frequency_invalid, schedule_interval_invalid, schedule_due_days_invalid, schedule_title_invalid, schedule_start_in_past, schedule_end_before_start; 503 busy_retry.
/** GET /v1/schedules?tenantId=&siteId=&status=active|cancelled&limit=&offset= (newest first, default 50, max 200) */
export interface Schedule {
  id: Uuid; workspaceId: Uuid; siteId: Uuid; templateId: Uuid; templateVersion: number; title: string; frequency: 'daily' | 'weekly' | 'monthly' | 'yearly'; interval: number;
  startDate: string; endDate: string | null; timezone: string; dueAfterDays: number; inspectorMembershipId: Uuid; reviewerMembershipId: Uuid | null;
  status: 'active' | 'cancelled'; revision: number; overdueCount: number /* PROVISIONAL rule */; createdAt: string;
}
/** GET /v1/occurrences?tenantId=&scheduleId=&overdue=true|false&dueFrom=&dueTo=&limit=&offset= (oldest due first, default 200, max 500). `overdue` is PROVISIONAL (DB): a draft or returned inspection past dueAt. */
export interface ScheduleOccurrence {
  id: Uuid; workspaceId: Uuid; scheduleId: Uuid; localDate: string; dueDate: string; dueAt: string; inspectionId: Uuid | null; inspectionStatus: InspectionStatus | null; cancelled: boolean; overdue: boolean | null;
}
