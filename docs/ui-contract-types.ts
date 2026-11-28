/**
 * Request and response types for the Backend routes, for the UI to COPY (no import from the Backend).
 * Source: the Backend DTO classes (the dto.ts file of each module under src) at the commit named below and DE's contract. Only fields that are verified are typed;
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
 * 413 payload_too_large, 422 rule errors (DB names), 502 database_error, 503 busy_retry (header Retry-After: 1; retry ONCE after a second).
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
export interface SyncResultApplied { clientOpId: Uuid; inspectionId?: Uuid; status: 'applied' | 'duplicate'; revision?: number; version?: number; formVersionId?: Uuid; findingIds?: Uuid[]; removedFindingIds?: Uuid[] }
export interface SyncResultRejected {
  clientOpId: Uuid; inspectionId?: Uuid; status: 'rejected';
  /** payload_mismatch, assignment_revoked, inspection_already_submitted, template_version_retired_or_missing, site_access_lost, validation_failed,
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

// ---- Not typed yet (no verified source): GET /v1/inspections, /:id, /:id/reviews, /:id/history, /:id/findings, reassign, reopen, schedules, evidence.
export type UnverifiedResponse = unknown;
