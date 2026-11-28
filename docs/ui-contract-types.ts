/**
 * Request and response types for the Backend routes, for the UI to COPY (no import from the Backend).
 * Read-route types come from DE's DB read contracts (REVIEW 176). Source: the Backend DTO classes (the dto.ts file of each module under src) at the commit named below and DE's contract. Only fields that are verified are typed;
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
export interface FormStatusRequest { expectedRevision: number; status: 'retired' | 'archived' | 'draft'; reason?: string /* required to retire or archive */ } // POST /v1/forms/:id/status -> 204
export interface CloneFormRequest { title?: Record<string, string> }               // POST /v1/forms/:id/clone -> { id }
export interface ValidateFormRequest { tenantId: Uuid; title: Record<string, string>; languages?: string[]; definition: Record<string, unknown> } // POST /v1/forms/validate

// ---- Inspection sync (POST /v1/inspections/sync). DB 061/067 NOT on TEST yet.
// Limits: 1 to 100 ops; findings op: at most 100 findings and 100 removals; body 1 MB; ops text over 900 KB gives 413 payload_too_large.
interface SyncOpBase { clientOpId: Uuid /* stable across retries, one per op */; inspectionId: Uuid; deviceNowAtSend?: IsoDateTimeWithZone; tenantId?: Uuid /* if set it must equal the batch tenantId */ }
export interface SyncStartOp extends SyncOpBase { op: 'start'; templateId: Uuid; siteId: Uuid; title?: string /* max 300 */ } // no expectedRevision
export interface SyncAnswersOp extends SyncOpBase { op: 'answers'; expectedRevision: number; answers: Array<{ questionId: string; value: unknown }> }
export interface SyncFinding { id: Uuid; questionId?: string; title: string /* 1-200 */; description?: string /* max 4000 */; priority: 'low' | 'medium' | 'high' | 'critical'; photoRefs?: string[] /* text labels, 1-200 chars each, max 10; proof of nothing */ }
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
export interface ResubmitRequest { expectedRevision: number; reply?: string /* max 2000; the DB requires one when no answer changed: 422 reply_required_when_unchanged */ }
// Errors: 409 inspection_revision_conflict, 409 inspection_not_returned, 409 inspection_not_reviewable, 404 inspection_not_found, 403 self_review_not_allowed.
// Responses: the DB's JSON (unverified until 062 is on TEST).

// ---- Reassign (POST /v1/inspections/:id/reassign). DB 062 NOT on TEST yet. Allowed from draft or returned only; caller must be a company manager.
export interface ReassignRequest { expectedRevision: number; membershipId: Uuid /* a MEMBERSHIP id, not a user id */ }
export interface ReassignResponse { inspectionId: Uuid; inspectorMembershipId: Uuid; revision: number /* the new revision */ }
// Errors: 404 inspection_not_found, 409 inspection_revision_conflict, 409 inspection_approved_immutable, 409 inspection_not_reassignable, 409 inspector_unchanged,
// 403 cannot_reassign_own_inspection, 422 inspector_not_in_tenant, 422 inspector_no_site_access. (HTTP codes are the Backend's choice.)

// ---- Read routes (thin views; the caller's own row level security decides every row). Types from the DB read contracts (DE files, Reviewer REVIEW 176).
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
/** GET /v1/inspections/:id/findings (oldest first). INSPECTORS WITHOUT findings.manage/read GET AN EMPTY LIST even for their own findings: keep findings from the sync result, do not rely on this route. Needs the findings.read permission: a reviewer with only the review key sees zero findings until 070 is applied. photoRefs exists only after DB 070. */
export interface InspectionFinding { id: Uuid; workspaceId: Uuid; siteId: Uuid; inspectionId: Uuid; questionId: string | null; title: string; description: string | null; priority: 'low' | 'medium' | 'high' | 'critical'; status: 'open' | 'action_created' | 'resolved'; createdAt: string }
// Review queue: NO view or function exists today (api.v_review_queue is planned in DB 070). Until then use GET /v1/inspections?status=submitted,in_review (RLS limits a reviewer to the stages they hold). There is no due date, so "overdue" cannot be computed.

// ---- Evidence discard (POST /v1/evidence/:id/discard, 204). DB 068, spec only.
export interface EvidenceDiscardRequest { tenantId: Uuid }
// Errors: 409 evidence_not_pending, 403 forbidden (not the uploader and unknown id give the same answer). Does NOT delete the stored object (no cleanup owner yet).

// ---- Not typed yet (no verified source): reopen (no DB function), schedules, evidence intent/confirm/download (change with DB 068).
export type UnverifiedResponse = unknown;

// ---- Review queue (GET /v1/inspections/review-queue?tenantId=&siteId=&assignedToMe=&limit=&offset=). DB 070 is a LOCAL DRAFT: NOT on TEST. Oldest submission first.
/** assignedToMe = "I hold the review key" (a stage key holder sees every inspection at that stage). The queue also lists the reader's OWN submissions and the DB refuses their
 *  decision (403 self_review_not_allowed): do not offer Approve/Return on a row where inspectorMembershipId is the reader's own membership. There is no "overdue": only waitingHours. */
export interface ReviewQueueItem {
  id: Uuid; workspaceId: Uuid; siteId: Uuid; templateId: Uuid; templateTitle: unknown /* jsonb, as stored (may be a localized object) */; title: string;
  status: InspectionStatus; currentStage: ReviewStage | null; inspectorMembershipId: Uuid; revision: number; submittedAt: string | null; waitingHours: number /* int */; assignedToMe: boolean;
}
