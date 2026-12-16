# Forms and inspections API contract (staging, draft)

> See also: [sync-start-and-finding-photos.md](sync-start-and-finding-photos.md) (sync ops and limits), [plans/](plans/test-apply-060-067.md) (draft apply plans), [README.md](README.md) (index).

All routes: `Authorization: Bearer <user JWT>`. The backend forwards the JWT; PostgreSQL RLS and api.* guards decide. No service key.

## Templates (M01/M02)
| Route | DB call | Success |
|---|---|---|
| GET /v1/forms?tenantId | api.v_forms | 200 list |
| GET /v1/forms/:id | api.v_forms | 200 |
| POST /v1/forms/validate {tenantId,...} (needs hse.forms.read) | form_validate | 200 `{valid, errors}`: `errors` is the DB list untouched, `valid` = the list is empty (an empty form gives `[{"code":"no_answerable_question"}]`, so `valid:false`) |
| POST /v1/forms | form_create_draft | 201 {id} |
| PUT /v1/forms/:id | form_save_draft (expectedRevision) | 200 (the new revision as a number) |
| POST /v1/forms/:id/submit | form_submit_for_approval | 204 |
| POST /v1/forms/:id/return | form_return_to_draft (expectedRevision, reason) | 204 |
| POST /v1/forms/:id/approve | form_approve_publish | 200 {version} |
| POST /v1/forms/:id/status | form_set_status (expectedRevision, status, reason: mandatory for retired, else 422 form_reason_required) | 204 |
| POST /v1/forms/:id/clone | form_clone | 201 {id} |
| GET /v1/forms/:id/versions | api.v_form_versions (no snapshot body) | 200 list |
| GET /v1/forms/:id/versions/:n | form_version_get | 200 snapshot |
| GET /v1/forms/:id/compare?from&to | form_compare_versions | 200 |

### Editing a published form (staging rule, DB 202612040001 on TEST)

Revision/canary ceremony is for production only. On staging an edit replaces the existing version in place:
`PUT /v1/forms/:id` on a **published** form keeps `status = published`, bumps `revision` by one, moves `updatedAt`,
and writes one new `hse.form_versions` row whose snapshot is the edited content, so `GET /v1/forms/:id` and
`GET /v1/forms/:id/versions` agree immediately after the call. No submit/approve round trip and no second person are
needed for that edit: the editor's own account is enough (the DB writes `published_by` = caller and leaves
`approved_by`/`approved_at` null because no approval happened). `POST /v1/forms/:id/submit`, `/return` and `/approve`
are unchanged and still work for anyone who wants the review flow; a draft is still edited as a draft and writes no
version row.

Two states still refuse the edit: `in_approval` gives 423 `form_locked_in_approval`, and `retired` gives
409 `form_status_transition_not_allowed` (before DB 202612040001 an edit silently moved a retired form to draft).
The edit path validates the new definition first, so invalid content is 422 `form_validation_failed` and never
becomes the served version. The database decides all of this; the Backend only forwards the call.

Live check (writes to the target it is pointed at, creates its own fixture form, prints every request and response):
`scripts/forms-published-edit-live-check.mjs`. Its env is listed at the top of the file.

## Expected denied / error responses (not interchangeable)
| Situation | Response |
|---|---|
| No/invalid token | 401 bearer_token_required |
| Row hidden by RLS (other company/site) on GET by id | 404 form_not_found |
| List where nothing is visible | 200 [] |
| Mutation without permission (RLS 42501) | 403 forbidden |
| Self-approval (approver = submitter or last editor) | 403 form_approver_must_differ_from_author |
| Publish without approval | 403 form_publish_requires_approval |
| Visible but not manageable (42501 form_not_permitted) | 403 form_not_permitted |
| Not visible id-based write (22023 form_not_found) | 404 form_not_found |
| Unsupported question type at publish / definition_too_large / too_many_questions | 422 with that code |
| Stale revision | 409 form_revision_conflict |
| Edit while in approval | 423 form_locked_in_approval |
| Illegal status move | 409 form_status_transition_not_allowed |
| Validation errors | 422 form_validation_failed |
| Missing change note / return reason | 422 |
| Anything unexpected | 502 database_error (no internals) |

## Offline sync (M03): POST /v1/inspections/sync
Body `{tenantId, ops[1..100]}`; op = `{clientOpId, type: start|answers|attach_evidence|findings|submit, inspectionId, payload, clientMeta?, deviceNowAtSend?}`; ids are client-generated UUIDs, stable across retries.
`deviceNowAtSend` is an optional ISO 8601 device clock time per op. It is forwarded as is; the DB removes it before computing the payload hash, so a retry with a new value stays the same op (duplicate). Needs DB 067 (findings op); until then do not send findings ops.
Response 200 `{results:[{clientOpId, status: applied|duplicate|rejected, reason?, details?}]}`, one per op, same order.
- Same clientOpId + same payload: `duplicate` with the stored outcome. Same id + different payload: `rejected payload_mismatch`, nothing overwritten.
- Reasons: payload_mismatch, assignment_revoked, inspection_already_submitted, template_version_retired_or_missing, site_access_lost, validation_failed, evidence_missing, server_conflict. A missing result is returned as rejected `server_no_result`, never as applied.
- Inspection is pinned to its form_version_id; template edits never affect it.
- Hidden conditional answers (default, flagged): kept on device, excluded from submission, validation and scoring.
- Queued ops are not "Submitted" until the response confirms `applied` or `duplicate`.
- DB side (api.inspection_sync, hse.sync_operations) is a Data Engineer deliverable; backend is pass-through.

### Payload comparison (Reviewer rule)
Same clientOpId/inspectionId with a payload is compared by SHA-256 of the CANONICAL JSON of the answers (sorted keys, no whitespace, UTF-8), computed in the database (digest(...,'sha256')), never a weak or client-supplied hash. Mismatch = rejected `payload_mismatch` (client equivalent: CLIENT_ID_PAYLOAD_MISMATCH), the stored record is untouched.

## Evidence (M05) - SPEC ONLY. DB 068 is NOT on TEST. The routes are mocked-test only until 068 is applied and verified there.
Source: DE's evidence_rpc doc (after 068) plus DE's amend facts of 2:37 AM. STATUS: the signatures below match DE's 068 migration text (hash prefix cbf70154da, rollback 5b1dede228). 068 is NOT applied on TEST, so these routes stay spec only: no route code until it is applied and the signature fixture is verified on TEST. The scanner and cleanup owner is still UNDECIDED (see below). Flow: api.evidence_create_intent -> the client uploads to storage at the returned storageKey -> the SCANNER path reads the bytes, hashes them, sniffs the type and scans, then calls api.evidence_report_scan(p_tenant_id, p_evidence_id, p_scan_state, p_sha256, p_detected_mime) (service_role only; clean needs both sha256 and detected mime) -> the uploader calls api.evidence_confirm(p_tenant_id, p_evidence_id, p_sha256) (3 arguments) -> api.evidence_get_download. The database cannot sign links or read bytes: the sha256 and detected type are claims by the caller (the scanner), checked against the declared type and size, the stored object (owner, size, mime) and the scan state. The confirm refuses `evidence_hash_mismatch` or `evidence_content_mismatch` when the uploader's sha256 differs from what the scan reported.
| Route (planned) | DB function | Returns |
|---|---|---|
| POST /v1/evidence/intents body {tenantId, linkedType inspection\|finding\|action\|follow_up, linkedId, fileName, mimeType, bytes, clientEvidenceId (required), originalSha256?, supersedes?} | api.evidence_create_intent(p_tenant_id, p_linked_type, p_linked_id, p_file_name, p_mime_type, p_size_bytes, p_original_sha256 default null, p_supersedes default null, p_client_request_id default null) | {evidenceId, storageKey, fileName, mimeType, status} |
| POST /v1/evidence/:id/confirm body {tenantId, sha256} | api.evidence_confirm(p_tenant_id, p_evidence_id, p_sha256) (3 args, amended; the earlier 4-arg form with p_detected_mime is gone) | void |
| POST /v1/evidence/:id/discard (new) | api.evidence_discard(p_tenant_id, p_evidence_id) (uploader, pending only) | void |
| GET /v1/evidence/:id/download?tenantId= (tenantId required, 400 without) | api.evidence_get_download(p_tenant_id, p_evidence_id) | {evidenceId, storageKey, fileName, mimeType, sizeBytes, sha256, supersededBy, expiresInSeconds 600, disposition attachment} |
| none | api.evidence_report_scan(p_tenant_id, p_evidence_id, p_scan_state clean or infected, p_sha256 default null, p_detected_mime default null) | CLOSED to service_role on TEST after step 084 (execute: owner only); the scan path is api.evidence_worker_report_scan, executable only by the database role sentriq_evidence_worker (not called by this API). Errors: evidence_hash_invalid, evidence_detected_mime_invalid, evidence_hash_mismatch |
| none (job) | api.evidence_cleanup_expired() | CLOSED to service_role on TEST after step 084 (execute: owner only); the cleanup path is api.evidence_worker_cleanup and api.evidence_worker_cleanup_done (step 085, applied on TEST), executable only by the database role sentriq_evidence_worker. That role has no login and no Worker runner or credential exists yet. This API does not call any of them |
- BREAKING: api.confirm_evidence(uuid,uuid) (046) now always refuses (`evidence_confirm_moved_to_evidence_confirm`). The code must call api.evidence_confirm with 4 arguments.
- The API signs the download link (600 s, from `expiresInSeconds`) from `storageKey`. With the amend, confirm no longer needs the Backend to read bytes: the route only forwards the uploader's `sha256` (3-argument confirm). The byte read, hash and header sniff (first about 4 KB, plus zip entry names where the type needs it) belong to the scanner path. The earlier plan of the Backend streaming a 25 MB hash inside a Vercel function is DROPPED for confirm (the timing assumption in (c) below only matters if the Backend ends up being the scanner).
- STATUS after step 084 on TEST (measured): service_role has no execute on api.evidence_report_scan or api.evidence_cleanup_expired. New: api.evidence_get_status and api.evidence_get_pending (authenticated, read-only). api.evidence_worker_pending_scans and api.evidence_worker_report_scan are executable only by the role sentriq_evidence_worker (no login, connection limit 3). The Backend calls none of the worker functions and holds no service key; who runs the Worker and with which credential is still undecided.
- DECISION NEEDED (service role, earlier text, kept for history): api.evidence_report_scan and api.evidence_cleanup_expired are service_role only, and the standing rule is that this Backend never holds the service-role key. So the scanner call and the cleanup job (which deletes the returned storageKeys) CANNOT live in this Backend as it stands. They need an owner outside it, or a decision by Mohamed. Nothing is built or assumed here.
  Options for Mohamed (NOT decided, nothing built): (A) a separate scanner worker with its own vault credential (one option, not decided by the owner; also runs cleanup and deletes the files); (B) a database timer for the row part of cleanup only (the files still need a worker, so it does not remove the need for A); (C) the service key inside this Backend (advised against, and against the standing rule).
- Idempotent retry (DE amend of 068, pending review): evidence_create_intent(..., p_supersedes, p_client_request_id uuid). The same id with the same data returns the same record; the same id with other data raises `evidence_request_id_reused` (22023). Pending DTO change (not made now): add optional `clientRequestId` (uuid) and pass it as `p_client_request_id` once the signature fixture has it; map `evidence_request_id_reused` to 409. Until the amend is applied, a retry creates a second pending row.
- Trust gap (a), narrowed by the amend: the scan now reports the sha256 and detected mime it saw, and confirm refuses a different sha256 (`evidence_hash_mismatch`). The DB still cannot read bytes; the proof is only as good as the scanner's report. The scanner does not exist yet.
- Uploads will NOT work after 068 (b): no scanner is chosen and nobody calls api.evidence_report_scan, so every confirm and every download is refused by design (`evidence_scan_required`). EV-AV stays BLOCKED. QA must not expect an upload to complete after 068 is applied; only intent, discard and the refusals can be tested.
- Unmeasured (c): hashing up to 25 MB as a stream inside a Vercel function with a time limit is an assumption, not a measurement. It needs a real timing on TEST (25 MB object, the uploader's token, cold and warm) before any evidence route is built.
- Pending expiry (DE): a pending (unconfirmed) intent expires after 24 hours (`evidence_pending_expired` on confirm). api.evidence_cleanup_expired() (service_role) rejects expired rows and returns their storageKeys so a job can delete the objects. Quota rule (design note): a pending row counts only if it was created within the last 24 hours; rejected rows never count. Each amend needs a fixture update (test/fixtures-rpc-signatures-pending.json) and a Reviewer pass before any route code.
- Replay of a client request id (a retry with the same `clientRequestId`) can return a row that is now rejected or expired. The client MUST check the returned `status` before it uploads or confirms, and make a new intent (new request id) if the row is rejected or expired.
- Quota by inspection_id (in the 068 migration text): the trigger defect (action or follow-up evidence carrying a foreign inspection_id) is fixed in the 068 migration text.
- Limits (1 MB = 1,048,576 bytes): photo 10 MB, file 25 MB, 100 MB per inspection, 20 files per inspection (temporary limit). The quota counts by inspection_id; a removed finding keeps its bytes. Rejected, discarded and superseded files do not count. Allowed (DE, amended): photos jpg, jpeg, png; files pdf ONLY (txt, csv, docx, xlsx, pptx are no longer allowed); everything else `evidence_type_not_allowed`. Still refused: svg, html, scripts, executables, macro documents, archives.
- Unscanned files: confirm and download are refused. `private.evidence_allow_unscanned()` (default false) is an open point for Mohamed.
- Errors (the message text IS the stable machine code, DE: map on the message, never on SQLSTATE): 42501 insufficient_privilege (no permission, unknown record or other tenant: one answer, map to 403 or 404 without telling which); 22023 for evidence_name_invalid, evidence_type_not_allowed, evidence_type_blocked, evidence_archive_refused, evidence_mime_mismatch, evidence_size_invalid, evidence_photo_too_large, evidence_file_too_large, evidence_inspection_full, evidence_inspection_bytes_exceeded, evidence_hash_invalid, evidence_content_mismatch, evidence_object_missing, evidence_object_mismatch, evidence_scan_required, evidence_infected, evidence_not_pending, evidence_not_found, evidence_scan_state_invalid, evidence_not_available, evidence_supersede_invalid; 42501 evidence_is_final, evidence_report_fields_are_set_by_the_service (direct update refused). HTTP mapping per name is NOT decided yet (22023 is one SQLSTATE for validation, state and not-found names alike), so the API maps on the message text (plus the coming `evidence_request_id_reused`, proposal 409): proposal 422 for rules and limits, 404 evidence_not_found, 409 evidence_not_pending and evidence_supersede_invalid, 409 evidence_scan_required and evidence_not_available (see the evidence error table below for the exact statuses; evidence_infected is 422).
- Code aligned to the 068 MIGRATION TEXT (202611250068_hse_evidence_intake.sql, signatures read from it, not from this doc; DB 068 is applied on TEST (migration history up to 089); evidence routes are not proven with a real upload): intent sends p_tenant_id, p_linked_type, p_linked_id, p_file_name, p_mime_type, p_size_bytes, p_original_sha256, p_supersedes, p_client_request_id (clientEvidenceId is REQUIRED by this API and maps to p_client_request_id; a reused id with other content = 409 evidence_request_id_reused). Removed from the intent body: inspectionId, questionId, sha256, originalBytes (the DB has no such arguments; sending them is a 400). Confirm sends p_tenant_id, p_evidence_id, p_sha256, so the body needs tenantId. The API-side type check is stricter than the DB 068 draft on HEIC: this API accepts jpeg, png and pdf only and refuses heic and heif (the DB draft is DE's file). Download needs ?tenantId=. Download has no Backend scan gate: per DE, table CHECKs from pg_constraint, not checked by me) scan_state can only be clean, infected or not_scanned and status pending, confirmed or rejected; the DB refuses everything but confirmed and not infected, and refuses not_scanned unless its allow-unscanned switch is on. If a state is ever added the gate must return (the code has a check that would act only if the DB return carried a scan field; it does not today, so it is NOT active protection until DE decides on such a field). A reviewer download needs a storage policy that does not exist in any migration I can read: not proven. photoRefs on findings are labels only and nothing joins them to evidence (match by the client label in evidence original_name, DE's working rule, pending Mohamed).
- evidence_target_missing (22023, DB 068; the inspection a new evidence row points to is gone): the Backend answers 404 {code: evidence_target_missing} (a missing resource, like evidence_not_found). Mocked test only.
- Undecided: scanner vendor, allow-unscanned switch, 20-files limit.

## Schedules and occurrences (M07) - DB 069 (DE draft v3, LOCAL, NOT on TEST)
- Routes (code and mocked tests exist; types in ui-contract-types.ts): GET /v1/schedules?tenantId&siteId&status&limit&offset (v_schedules), POST /v1/schedules (api.schedule_create), POST /v1/schedules/:id/cancel {expectedRevision, reason}, POST /v1/schedules/:id/reassign {expectedRevision, membershipId}, POST /v1/schedules/:id/upgrade {expectedRevision}, GET /v1/occurrences?tenantId&scheduleId&overdue&dueFrom&dueTo&limit&offset (v_occurrences). They answer 502 database_error on TEST until 069 is applied.
- Changes from the old 065 spec: create takes title and inspectorMembershipId (not assigneeMembershipId), optional reviewerMembershipId, dueAfterDays 0-365; cancel and reassign need expectedRevision; reassign has no reason; cancel/reassign return JSON (200), not 204; the occurrences filter is overdue/scheduleId/dates, not status.
- Behaviour (from the DB file): tenant managers create, cancel, reassign and upgrade; an inspector may read their own schedules. Create pins the LATEST published version and generates 30 days of draft inspections at once. Cancel removes only untouched future drafts; reassign moves only untouched future drafts. A manager who is the current inspector cannot reassign their own schedule (403 cannot_reassign_own_schedule). Upgrade changes only new occurrences. Revision conflict is 409 schedule_revision_conflict (P0409, never retried). overdue and overdueCount are PROVISIONAL in the DB.
- Daily generation (JOB_SPEC_schedule_generate): private.schedule_generate is granted to service_role only; the Backend has no service key, so NOTHING generates after the first 30 days yet. Open for Mohamed: which role calls the planned wrapper api.schedule_generate_run(), pg_cron or a Backend scheduler, back-fill (default no). The Backend has no job code for this.
- reviewer_same_as_inspector (22023, DB 069 schedule_create and schedule_reassign): 422 {code: reviewer_same_as_inspector}.
- Reason length: the Backend DTO counts all characters (min 5, max 2000); the DB counts NON-space characters (at least 5). So "a    " passes the DTO and the DB answers reason_too_short, which the Backend maps to 422 {code: reason_too_short}. Dates (startDate, endDate, dueFrom, dueTo) must be real calendar dates; 2026-02-31 is 400 at the Backend.
- Not run against any database.

## Return routing (Mohamed 27729263, hybrid)
A returned submission resumes at the returning stage only if every changed answer is one of the flagged questions; if any unflagged answer changed it restarts at stage 1. Return reason is always mandatory; flags optional. Each resubmission is a new history event that records which answers changed. The DB (M04, DE) enforces and stores this; src/policy/policy.ts holds the reference function and tests the API vectors.

## Mohamed's decisions that touch the API (27761103, 27764778)
- Return: reason mandatory. Changed answers are computed SERVER-SIDE from stored answers, never from the client body. Resubmission needs a real change: with flagged questions at least one flagged answer, finding or evidence must change (else 422 resubmit_no_real_change); flagged-only change resumes at the returning stage; any unflagged change restarts at stage 1. The reply is an optional note and never allows a resubmit alone (product rule; DB 076 is a draft, not on TEST). History stores the changed question ids per resubmission.
- Hidden answers: dropped from submission, validation and scoring, kept on the device. Submit audit records which questions were dropped and the rule that hid them. If a hidden question has a finding, hiding needs explicit confirmation (request field `confirmHiddenFindings`) and the finding is kept, never deleted silently. DB/RPC (DE M03).
- Template approval: creator, last editor and submitter cannot approve (DB, done in 058 fixup 2); not applied to inspections. Approve permission: superadmin by default, delegable to a functional role by the superadmin only. Preview before approval is optional; opening it is written to audit and never blocks approve.
- Reopen (inspections.reopen, separate key): only from approved, reason mandatory, creates a NEW revision, keeps the original approval in history, notifies earlier approvers. Optional hard lock after N days. Planned: POST /v1/inspections/:id/reopen {reason}. DB: DE M04.
- Schedules stay pinned to their version. Mandatory-upgrade option for critical changes: only for schedules not yet started, with notification, never changes a delivered inspection. Planned: POST /v1/schedules/:id/upgrade {toVersion, reason}.
- Evidence: 10/25/100 MB, no video, 10-minute links, executable files blocked, virus scan, client-side compression keeping a hash of the original, resumable chunked upload. Allowed types follow the DB 068 allowlist (DE): photos jpeg, png; files pdf only (no webp, no HEIC). After DB 068 the DB cannot read bytes: the scanner path hashes and sniffs the content and reports it with api.evidence_report_scan (service_role only); the uploader's confirm sends only `p_sha256`; the DB enforces limits and the 100 MB aggregate (see the Evidence section).
- Stage chain 0-3 frozen at publish; a finding with severity critical forces at least one review stage whatever the template says (DB).
- Single approver mode: enabled by the platform operator only, active only while fewer than 2 eligible members, every self-approval stamped self-approved. External guest approver option. DB/operator, later.

## Review, resubmit, reopen (M04) - DB pending (DE): api.inspection_review_decide(p_id, p_expected_revision, p_decision, p_reason), api.inspection_resubmit(p_id, p_expected_revision, p_reply), api.inspection_reopen(p_id, p_expected_revision, p_reason) (name proposed)
- POST /v1/inspections/:id/review {expectedRevision, decision: approve|return, reason, flaggedQuestionIds?}. The API sends the DB strings "approved" / "returned" as p_decision. Errors (DB names): 403 self_review_not_allowed / inspection_review_not_permitted, 404 inspection_not_found, 409 inspection_not_reviewable, 409 inspection_revision_conflict (DB P0409 inspection_revision_conflict or inspection_review_stale), 422 flag_unknown_question / flags_only_on_return / reason_too_short, 503 busy_retry (lock timeout).
- POST /v1/inspections/:id/resubmit {expectedRevision, reply}: routing from STORED answers (flagged-only change resumes at the returning stage, any unflagged change restarts at stage 1); `reply` is an optional note (DB 076 draft); 422 resubmit_no_real_change when nothing really changed.
- POST /v1/inspections/:id/reopen {expectedRevision, reason}: separate privilege, only from approved, new revision, 403 reopen_not_permitted, 409 inspection_not_approved.
- Evidence intent also accepts originalSha256 (hash of the original before compression), supersedes and clientEvidenceId (required). Schedules: frequency daily|weekly|monthly|yearly, interval 1..52; reason_too_short = 422.

### Round-3 notes
- review: `reason` optional on approve, required (min 5) on return; `flaggedQuestionIds` (max 300) only with return (422 flags_only_on_return otherwise), passed to the DB as p_flagged_question_ids.
- The DB computes return routing and changed answers; src/policy/policy.ts is the executable spec used for test vectors and for a parity test against the DB function.
- Schedules: one-off ("once") frequency is deliberately out (brief: daily, weekly, monthly, yearly). A one-off inspection is a normal assignment, not a schedule.

## DEPLOY ORDER (hard rule)
DEPLOY NOTE (proxy): `trust proxy` is set to 1 in src/hardening.ts, which is correct ONLY when exactly one proxy hop (Vercel) sits in front of the Backend. With more hops (a CDN or another proxy in front) the client IP, and so the per-IP rate limit, is wrong or can be spoofed by a forged X-Forwarded-For; change it to the real hop count first.

Do NOT deploy this backend to any environment until every object in `src/db-contract.ts` marked `pending` exists on that environment's database (M03 inspection_sync = 061, M04 review/resubmit/reopen incl. `p_flagged_question_ids` = 062, M05 evidence = 068, M07 schedules = 065). Applied on TEST today: 057, 058, 059. A contract test fails if the code calls a DB object missing from the manifest. No live backend deploy is approved.

## Scripts (QA / Reviewer)
- `scripts/check-db-contract.sql`: read-only, run as DB admin; lists which manifest objects exist. `scripts/check-db-contract.mjs`: same through the PostgREST OpenAPI, needs a signed-in user token in SUPABASE_USER_JWT (anon cannot read it).
- `scripts/isolation-check.mjs`: criterion 5 cross-company checks with each user's own session (env in the file header). All mutations are expected to be refused, so a pass changes no data.

## Operations note: stuck transactions

Recommendation (not applied, needs approval): set `idle_in_transaction_session_timeout` (for example 30 s) on the API role so an abandoned client transaction cannot hold the `for update` row lock on a form and queue later calls. DE's lock_timeout (3 s) in the RPCs makes waiting calls fail fast instead of hanging.


## Sync findings op and error codes (DB 067)
Op `findings`: `{clientOpId, op:"findings", inspectionId, expectedRevision, findings:[{id uuid, questionId?, title 1-200, description? max 4000, priority low|medium|high|critical, photoRefs? max 10}], removeFindingIds:[uuid], confirmHiddenQuestionIds:[text], deviceNowAtSend?}`. `deviceNowAtSend` must be ISO 8601 with Z or an offset (else 400). An op `tenantId` different from the batch `tenantId` is refused (400 tenant_mismatch).
The endpoint answers HTTP 200 with one result per op. Finding errors are NOT HTTP codes: a rejected op is `{status:"rejected", reason:"validation_failed", errors:[{code, question_id, detail}]}`. Codes: finding_id_required, finding_title_invalid, finding_description_invalid, finding_priority_invalid, finding_unknown_question, finding_on_hidden_question, finding_photo_refs_invalid, finding_id_conflict, finding_not_removable, too_many_findings. Applied: `{status:"applied", revision, findingIds, removedFindingIds}`. A rejected op does not move the revision: send the next op with the same expectedRevision. Other reject reasons are passed through as the DB sends them (site_access_lost, assignment_revoked, inspection_already_submitted, payload_mismatch, revision_conflict, inspection_returned, not_permitted, previous_op_rejected, op_not_supported, op_malformed).
Sync result facts from the DB (design note, read from 067/072, not run): (1) an unknown op type is rejected by the DB as `{status:"rejected", reason:"validation_failed", errors:[{code:"op_malformed"}]}`; `op_not_supported` appears only for type `attach_evidence`. The Backend refuses an unknown op type first (400), so the UI normally sees neither. (2) A malformed uuid (tenantId, clientOpId, inspectionId) makes the DB answer that op WITHOUT `clientOpId`: clients must match results BY POSITION (the Backend returns one result per op, in request order, and fills clientOpId when the DB left it out and the counts agree). The Backend refuses malformed uuids before the DB (400), so this is a safety net only. (3) An applied submit result carries `status: "applied"` for the OP; the inspection status is not in it (use `stage`).
A bad uuid in `payload.siteId` or `payload.templateId` of a `start` op is 400 `invalid_uuid` (body has `field` and `clientOpId`). Each clientOpId must be unique inside one batch: a repeat is 400 duplicate_client_op_id (case-insensitive) before the DB. Across batches the same id is the DB's retry rule (same payload = duplicate result, changed payload = payload_mismatch).
Whole-call failures: 403 forbidden, 409 inspection_revision_conflict, 503 busy_retry (Retry-After: 1), 502 database_error.

## Sync queue: what the client does after each answer (read from 061/067/072 SQL and the Backend code; NOT run against a DB)
Rules behind the table: the DB stores the result of every op it ran (same clientOpId + same payload = the stored result is replayed, a rejection stays a rejection; same clientOpId + changed payload = `payload_mismatch`, not stored). Ops of one inspection that follow a rejected op in the SAME call get `previous_op_rejected` (not stored). The Backend refuses a bad request as a whole (400) and runs nothing.

| Answer | Stored by DB? | Client action | Loops forever if the client... |
|---|---|---|---|
| applied / duplicate | yes | remove from queue; keep result.revision as the next expectedRevision | |
| 400 (any code) | no, nothing ran | a client bug, a retry is the same 400. Find the bad op (DTO errors name `ops.N.field`; our codes carry clientOpId: tenant_mismatch, duplicate_client_op_id, reply_invalid, invalid_uuid), fix or park that op, resend the rest | resends the same batch |
| 413 payload_too_large | no | split the batch; a single op over 900,000 bytes can never be sent: park it and show an error | resends the same batch, or one oversized op |
| 401 | no | refresh the token, resend once; if refresh fails, sign out | keeps resending with a dead token |
| 403 forbidden (whole call) | no | permission is gone: stop sending, keep the queue, tell the user | resends |
| 409 inspection_revision_conflict (whole call) | no | rare: api.inspection_sync does not raise it as a whole-call error (the per-op revision_conflict is SY001, a stored rejection, see below); it would only come from an unexpected 40001/P0409. If seen: read the inspection again, rebuild the ops with the new expectedRevision and NEW clientOpIds | resends the same batch |
| 429 | no | wait (back off, at least a few seconds), resend | resends at once |
| 503 busy_retry | no | wait `Retry-After` (1 s) and back off, resend the same batch (safe: the DB replays) | |
| 429 sync_log_cap_reached (DB 073 draft; whole call rolled back, `Retry-After: 60`) | no | wait at least a minute, then resend the same batch; the cap is per hour, so keep backing off (minutes) while it repeats | resends at once |
| 502 database_error | no | a Backend or DB fault: back off long (minutes), after 3 tries park the queue and report; a permanent cause (missing DB function) never clears by itself | retries at a fixed short interval without end |
| rejected `revision_conflict` | YES, stored | the op is dead for that id. Re-read the inspection, rebuild with the new expectedRevision and a NEW clientOpId | resends the same op (same stored rejection, forever) |
| rejected `assignment_revoked`, `site_access_lost`, `not_permitted` | YES (assignment_revoked is not stored when the user has no membership at all) | access changed: park the op and tell the user. If access returns, resend with a NEW clientOpId | resends the same id |
| rejected `inspection_already_submitted` | YES | the inspection is closed for sync: drop the op, refresh the inspection | resends |
| rejected `inspection_already_exists` (start) | YES | the start already happened under another id: drop it, refresh | resends |
| rejected `template_version_retired_or_missing` | YES | cannot start now: park, tell the user | resends |
| rejected `validation_failed` from the apply path (+errors), `resubmit_no_real_change` (DB 076 draft) | YES | user must fix the data; resend as a NEW op with a NEW clientOpId | resends the same op |
| rejected `validation_failed` (ANY: also an op on a cancelled schedule draft, DB 074 draft shape errors[0] {op_failed, "23514"}, text inspection_cancelled does not reach the result) | same op: no; a fixed, new op: yes | BLOCKING. The Backend adds `blocking: true` to every rejected/validation_failed result and nothing else. Client rule: never retry it in a loop, never drop it, keep the op and the unsent answers on the device, show it in the blocked list with the UI text for this case (the UI owns the wording; F88 shows a two-cause text that starts "The server did not accept this. Open the inspection and check the answers." and adds the cancelled-with-schedule hint). The text "This item was cancelled or no longer accepts changes. Ask your admin." / "تم إلغاء هذا العنصر أو لم يعد يقبل التعديلات. اسأل المسؤول." is ONLY for the cancelled case, not for every validation_failed No automatic retry. Manual resend as a NEW op with a NEW clientOpId only after the user fixed the cause. `blocking` is a new result field the UI must handle. (Design recommendation, not yet decided; the DB replay of a rejected op is untested on a real DB) | never auto-resends |
| rejected `validation_failed` with error `op_malformed` (unknown op type, missing ids) | NO (earlier branch, not stored) | a client bug; fix the op (the Backend normally refuses these first with 400); same advice: a new op | resends it unchanged |
| rejected `op_not_supported` (attach_evidence) | NO | always refused, never works: drop the op. Evidence goes through the evidence routes, not sync | keeps `attach_evidence` ops in the queue |
| rejected `payload_mismatch` | NO | the same id was sent with changed content: use a new id for the changed op, or resend exactly the stored content. Never regenerate content under an old id | rebuilds the op content but keeps its id |
| rejected `previous_op_rejected` | NO | fix the earlier op first (new id), then resend this op unchanged; if it also carries an old expectedRevision it will get `revision_conflict` | drops the first op but keeps resending the later ones against the old revision |
| rejected `server_no_result`, `server_conflict` (Backend-made) | no | treat as unknown: resend the same op once (the DB replays if it ran); if again, park and report | retries without a limit |
Client rule of thumb: an op is either finished (applied, duplicate, or a stored rejection) or it needs a NEW clientOpId. The same id is only for resending the same bytes after a transport failure or a 429/502/503.
Backend side: nothing in the Backend retries an op by itself except one retry of a DB lock timeout (55P03) before 503; conflicts (40001, P0409) are never retried.

## Read routes and reassign (thin views, local code; DB 062 not on TEST)
- GET /v1/inspections?tenantId=&siteId=&status=a,b&limit=&offset= (v_inspections, no answers, newest updated first), GET /v1/inspections/:id (full row with answers), /:id/reviews (v_inspection_reviews), /:id/history (v_inspection_history, sorted by createdAt, exists only after 062, snake_case tenant_id), /:id/findings (v_findings). All use the caller's token; the views are security_invoker, so RLS decides rows. Types: ui-contract-types.ts.
- GET /v1/inspections and GET /v1/inspections/review-queue first call api.can_list_inspections(p_tenant_id, p_site_id) with the caller token (DB 093, on TEST). `false` gives 200 with an empty list `[]` and no list query; `true` runs the normal list query and RLS decides each row; a non-boolean answer is 502 `database_error`; a timeout is 504 `database_timeout`. Response shape is unchanged. DB 092 hides cancelled drafts in v_inspections; the shape is the same. Mocked tests only; not run on a real DB with a user session.
- POST /v1/inspections/:id/reassign {expectedRevision, membershipId} -> api.inspection_reassign (a MEMBERSHIP id). POST /v1/evidence/:id/discard {tenantId} -> api.evidence_discard (068).
- Behaviour to know: reviews, history and findings return 200 with an EMPTY list (not 404) for an inspection the caller cannot see; the detail route gives 404 inspection_not_found for missing and invisible alike. Reassign by someone who is not a company manager returns 404 inspection_not_found (the DB's behaviour), not 403. The history route answers 502 database_error on TEST until DB 062 is applied (the view does not exist there).
- NONE OF THIS HAS RUN AGAINST A REAL DATABASE. The read routes, reassign and discard are covered only by unit tests with mocked services and a mocked PostgREST client (argument names, query strings, validation, error mapping, empty lists). Column names come from DE's read contracts, not from a live query. Needs a real run on TEST with user tokens after 062 before any claim that they work.
- DB 070 additions (LOCAL DRAFT, NOT on TEST, rollback 070 first, does not need 069): GET /v1/inspections/review-queue (api.v_review_queue; columns in ui-contract-types.ts; oldest first; filters tenantId, siteId, assignedToMe, limit, offset). assignedToMe means "I hold the review key" (a stage key holder sees every inspection at that stage). The queue also lists the reader's own submissions and the DB refuses their decision (self_review_not_allowed), so do not offer it. No overdue, only waitingHours. /:id/reviews gains flaggedQuestionIds and /:id/findings gains photoRefs (both routes select * so they pass through). Until 070 is applied the queue route answers 502 database_error. The queue, flaggedQuestionIds and photoRefs have NOT been run against any database (mocked unit tests only); the queue gives 502 on TEST until 070 is applied.
- Known gaps before 070 (DB, not hidden): no review queue (use status=submitted,in_review; "overdue" has no DB field); v_inspection_reviews lacks flagged_question_ids (they are in history for return events); v_findings lacks photo_refs and needs findings.read, so a reviewer holding only the review permission sees zero findings until 070 is applied. DE's DB 070 plans: api.v_review_queue, flagged_question_ids on v_inspection_reviews, photo_refs on v_findings, and a review-key read on findings. AFTER 070 those columns and the queue become available; the code reads them via select * and the queue route (see above).

## Route status vs the database (as of DE contract 060-067)
| Route | DB function | Status |
|---|---|---|
| forms (11 routes) | api.form_* | on TEST (057-059), argument names verified against the live catalog. DB 064 (conflict SQLSTATE P0409, lock timeout 55P03, status_unchanged, reason rule) is NOT on TEST: there the form conflict is still SQLSTATE 40001 until 064 is applied. The API maps by message name (form_revision_conflict), so it works with either code |
| POST /v1/inspections/sync | api.inspection_sync(p_ops) | in DE contract 061/067, NOT on TEST |
| POST /v1/inspections/:id/review | api.inspection_review_decide | in DE contract 062, NOT on TEST |
| POST /v1/inspections/:id/resubmit | api.inspection_resubmit | in DE contract 062, NOT on TEST |
| GET /v1/inspections, /:id, /:id/reviews, /:id/findings | v_inspections, v_inspection_reviews, v_findings (on TEST) | thin reads, columns from DE's read contracts; gaps listed above |
| GET /v1/inspections/review-queue | api.v_review_queue | DB 070 local draft, NOT on TEST |
| GET /v1/inspections/:id/history | api.v_inspection_history | DB 062, NOT on TEST |
| POST /v1/inspections/:id/reassign | api.inspection_reassign | DB 062, NOT on TEST |
| POST /v1/inspections/:id/reopen | none in 060 to 070 | answers 501 reopen_not_available, no DB call |
| evidence routes (intent, confirm, discard, download) | 068 (in review, NOT on TEST) | SPEC ONLY. TEST has only the old api.confirm_evidence(uuid,uuid), which 068 makes always refuse |
| schedules routes (list, create, cancel, reassign, upgrade, occurrences) | v_schedules, v_occurrences, schedule_* (069 local draft) | DB 069 NOT on TEST, mocked tests only |
Resubmit errors: 409 inspection_not_returned, 404 inspection_not_found, 422 resubmit_no_real_change (DB 076 draft; the reply is an optional note). inspection_not_reassignable is mapped to 409 (a state conflict like inspection_not_reviewable; there is no API route for reassign yet).

**Read "tests pass" with this:** the jest run reports 7 SKIPPED specs on purpose. They are the signature checks for functions that do not exist in the database yet, so these routes are NOT proven to work: `inspection_reopen`, `evidence_create_intent`, `evidence_confirm`, `evidence_get_download`, `schedule_create`, `schedule_cancel`, `schedule_reassign` (spec names in src/pending-rpc-signatures.spec.ts, one `it.skip` each, driven by `verified:false` in test/fixtures-rpc-signatures-pending.json). Planned DB names for these are not final.
Spec-only routes must not be part of any deploy, QA or acceptance claim until a DB function exists and its signature is added to test/fixtures-rpc-signatures-pending.json (verified:true).


Approve template refusal (DB 071, stopgap): form_approver_must_differ_from_author (42501) returns 403 {code, message}; message is the DB HINT, passed through (max 300 chars), absent when the DB sends none. Mocked tests only.

## Who can start, sync and read findings (DE roles test, relayed, not run by the Backend)
- To start and sync at all an employee needs hse.forms.read (tenant scope), hse.inspections.read and hse.inspections.create at the site. With ONLY the create key, start is rejected with template_version_retired_or_missing (a misleading name: it is a missing permission). The UI should not treat it as a retired template without checking the user's keys.
- An assigned inspector without hse.findings.manage can create and edit their own open findings through sync, but cannot read findings back: v_findings gives 0 rows. GET /v1/inspections/:id/findings is NOT a list inspectors can rely on (an empty list is normal for them). The app must keep its own findings from the sync result. Only holders of findings.read (and, after DB 070, the review key) get rows.
- No Backend code change: /:id/findings forwards the caller's token and returns whatever RLS allows.

## Evidence error codes (DB 068, spec only until 068 is on TEST)
Each keeps its own `code` in the body. 422: evidence_infected, evidence_hash_mismatch, evidence_hash_invalid, evidence_content_mismatch, evidence_detected_mime_invalid, evidence_object_mismatch, evidence_name_invalid, evidence_type_blocked, evidence_type_not_allowed, evidence_size_invalid, evidence_archive_refused, evidence_mime_mismatch, evidence_inspection_full, evidence_inspection_bytes_exceeded. 413 (one file over its own limit): evidence_file_too_large, evidence_photo_too_large. 409 (record state): evidence_scan_required, evidence_scan_state_invalid, evidence_pending_expired, evidence_object_missing, evidence_supersede_invalid, evidence_request_id_reused, evidence_not_available, evidence_not_pending, payload_mismatch. 404: evidence_not_found, evidence_target_missing. Per-inspection totals are 422 (like submission_too_large), not 413. Form: form_approve_not_permitted and form_retire_not_permitted are 403 with their own code.
Coverage: test/db-raised-names.json lists every DB-raised name and how it is treated; src/db-error-coverage.spec.ts fails on a name that is on no list. Run with DE_FILES_DIR=<folder of DE patches/sql> to also compare against the DE files.

## Lists and paging
GET /v1/forms, /v1/inspections, /v1/inspections/review-queue, /v1/schedules, /v1/occurrences take limit and offset (offset 0 to 100000; limit 1 to 200, occurrences 1 to 500; over the maximum is 400, never clamped). Defaults: 50 (forms 200, occurrences 200). Unknown query params are 400 (GET /v1/forms used to ignore them). Per-record reads (reviews, history, findings, versions) are not paged.
Keyset paging (GET /v1/inspections and GET /v1/inspections/review-queue): the body stays an array. When a page is full (as many rows as `limit`), the response header `X-Next-Cursor` holds an opaque cursor; send it back as `?cursor=<value>` with the same filters to get the next page, which starts strictly after the last row of the previous page. No OFFSET is used, so a deep page costs the same as the first one. A page with fewer rows than `limit` has no header (a full last page gives one more, empty, page). `cursor` together with `offset` is 400 `cursor_with_offset`; a cursor that is not one the server issued for that route is 400 `invalid_cursor`. Order is updatedAt desc, id desc (list) and submittedAt asc, id asc with null submittedAt last (queue). A cursor belongs to the filters it was issued with (tenantId, siteId, mine, status, assignedToMe, limit may stay): send the same filters on every page. The server does not store the filters in the cursor, so a cursor used with other filters is not an error but pages from that position of the new result; to change a filter, start again without a cursor. `offset` still works as before for callers that do not use the cursor. The browser can read the header (CORS exposes `X-Next-Cursor`).

## UI error table (DB error name, HTTP status, body code, message drafts EN and AR)
The body is `{code}` (and `message` only where noted). Show the UI text for the `code`, never the raw server text. AR is a DRAFT for a native review. Statuses are the Backend's choice (mocked tests in db-error-map.http.spec.ts); DB names are DE's. The 413 limits come from Mohamed's 10/25/100 MB decision.

### Any route
| DB name or Backend code | HTTP | Body code | UI text (EN) | UI text (AR, draft) |
|---|---|---|---|---|
| forbidden | 403 | same | You do not have permission to do this. | ليس لديك صلاحية للقيام بذلك. |
| bearer_token_required / invalid_or_expired_token / invalid_token_payload | 401 | none: body is {statusCode, message, error}; key the UI on HTTP 401 (the same words come back in `message`; `unauthorized` with a code appears only on mine=true without a user, unreachable behind the guard) | Please sign in again. | يرجى تسجيل الدخول مرة أخرى. |
| identity_provider_unreachable / identity_provider_error | 503 | none: body message is the name (no code, no Retry-After); a transient fault of the sign-in service, safe to try again | The sign-in service is unreachable. Try again in a moment. | خدمة تسجيل الدخول غير متاحة. حاول مرة أخرى بعد قليل. |
| (rate limit) | 429 | Retry-After header | Too many requests. Wait a moment and try again. | طلبات كثيرة جدًا. انتظر قليلًا ثم حاول مرة أخرى. |
| (lock timeout 55P03) / form_locked_try_again (DB 064) | 503 | busy_retry | The system is busy. Try again in a moment. | النظام مشغول. حاول مرة أخرى بعد قليل. |
| (unmapped DB error) | 502 | database_error (text only) | Something went wrong on our side. Try again, and contact support if it continues. | حدث خطأ من جانبنا. حاول مرة أخرى، وتواصل مع الدعم إذا استمر الخطأ. |
| payload_too_large | 413 | same | Too many changes at once. Sync again in smaller parts. | عدد التغييرات كبير دفعة واحدة. زامن مرة أخرى على دفعات أصغر. |
| tenant_mismatch | 400 | same | This change belongs to a different company. | هذا التغيير يخص شركة أخرى. |

### Findings and corrective actions
| DB name or Backend code | HTTP | Body code | UI text (EN) | UI text (AR, draft) |
|---|---|---|---|---|
| action_not_found / finding_not_found | 404 | same | This item no longer exists, or it belongs to a draft you cannot see. | هذا العنصر لم يعد موجودًا، أو يخص مسودة لا يمكنك رؤيتها. |
| action_owner_invalid / action_status_invalid / action_comment_invalid | 422 | same | Check the owner, the status and the comment, then try again. | تحقق من المسؤول والحالة والتعليق، ثم حاول مرة أخرى. |
| action_revision_conflict | 409 | same | Someone else changed this action. Reload it and make your change again. | قام شخص آخر بتعديل هذا الإجراء. أعد تحميله ونفّذ تعديلك مرة أخرى. |
| action_manage_not_permitted / action_read_not_permitted | 403 | same | You do not have permission to do this on this action. | ليس لديك صلاحية للقيام بذلك على هذا الإجراء. |
| assigned action fields or transition are restricted / closure reviewers can only approve or return closure | 403 | action_transition_not_permitted | This action is assigned to you, so you can only move it forward or return it, and a closure reviewer can only approve or return the closure. | هذا الإجراء مُسند إليك، لذا يمكنك تحريكه للأمام أو إعادته فقط، ومراجع الإغلاق يمكنه اعتماد الإغلاق أو إعادته فقط. |

### The new journey surface (CONTRACT.md §7)

Every route added for the new journey answers `{ code, error: { code, message, messageAr, details, requestId } }`: the flat
`code` is kept for this table, the `error` object carries both languages and the request id.

| DB name or Backend code | HTTP | Body code | UI text (EN) | UI text (AR, draft) |
|---|---|---|---|---|
| validation_failed | 400 | same | Some fields are missing or invalid. Check the highlighted fields and try again. | بعض الحقول ناقصة أو غير صالحة. تحقق من الحقول المحددة ثم حاول مرة أخرى. |
| invalid_tenant_id | 400 | same | The company context is missing or not valid. | سياق الشركة ناقص أو غير صالح. |
| invalid_cursor / invalid_limit | 400 | same | The page link is not valid. Reload the register. | رابط الصفحة غير صالح. أعد تحميل السجل. |
| assignee_equals_reviewer | 400 | same | The assignee and the independent closure reviewer must be different people. | يجب أن يكون المسؤول ومراجع الإغلاق المستقل شخصين مختلفين. |
| contractor_company_required | 400 | same | A contractor company is required for a contractor worker. | شركة المقاولات إلزامية لعامل المقاول. |
| multiple_primary_engagements | 400 | same | A worker can have only one primary engagement. | لا يمكن أن يحمل العامل أكثر من ارتباط أساسي واحد. |
| empty_note / reason_required / deny_reason_required | 400 | same | A reason is required for this change. | يلزم إدخال سبب لهذا التغيير. |
| capability_denied | 403 | same | You do not have permission to do this. | ليس لديك صلاحية للقيام بذلك. |
| owner_only | 403 | same | Only the Platform Owner can do this. | مالك المنصة وحده يمكنه القيام بذلك. |
| self_closure_forbidden | 403 | same | The assignee of a corrective action can never close it. An independent reviewer must verify the closure. | لا يمكن لمن أسند إليه الإجراء التصحيحي إغلاقه. يجب أن يتحقق مراجع مستقل من الإغلاق. |
| site_outside_delegation | 403 | same | This site is outside your delegated scope. | هذا الموقع خارج النطاق المفوّض إليك. |
| notes_only_scope_required | 403 | same | Supervisor access on this engagement allows reading and adding notes only. | صلاحية المشرف على هذا الارتباط تتيح القراءة وإضافة الملاحظات فقط. |
| not_found / company_not_found / template_not_found | 404 | same | This item was not found in the active company. | هذا العنصر غير موجود في الشركة النشطة. |
| stale_revision | 409 | same | Someone else changed this record. Reload it and make your change again. | قام شخص آخر بتعديل هذا السجل. أعد تحميله ونفّذ تعديلك مرة أخرى. |
| invalid_transition / not_resendable / scope_not_grantable | 409 | same | This record cannot move to that state from where it is now. | لا يمكن نقل هذا السجل إلى هذه الحالة من وضعه الحالي. |
| code_taken / email_exists / invitation_pending | 409 | same | This code or email is already in use in the active company. | هذا الرمز أو البريد الإلكتروني مستخدم بالفعل في الشركة النشطة. |
| published_immutable / already_published / already_submitted / inspection_not_in_progress | 409 | same | This record cannot be changed in its current state. | لا يمكن تعديل هذا السجل في حالته الحالية. |
| entitlement_inactive | 422 | same | This module is not enabled for the active company. | هذه الوحدة غير مفعّلة للشركة النشطة. |
| site_not_in_tenant / engagement_site_not_found | 400 | same | This site does not belong to the active company. | هذا الموقع لا يخص الشركة النشطة. |
| org_unit_site_mismatch / engagement_site_org_mismatch | 400 | same | The organizational unit is not linked to this site. | الوحدة التنظيمية غير مرتبطة بهذا الموقع. |
| due_date_in_past | 400 | same | The due date must be today or later. | يجب أن يكون تاريخ الاستحقاق اليوم أو بعده. |
| invalid_duration / rationale_required / expiry_in_past | 400 | same | Check the duration, the rationale and the expiry date, then try again. | تحقق من المدة والمبرر وتاريخ الانتهاء، ثم حاول مرة أخرى. |
| form_not_published / unknown_question / required_answers_missing | 400 | same | This form cannot be used as it is: check that it is published and that every required question is answered. | لا يمكن استخدام هذا النموذج كما هو: تحقق من أنه منشور ومن الإجابة عن كل سؤال إلزامي. |
| finding_not_found | 404 | same | This finding was not found in the active company. | هذه الملاحظة غير موجودة في الشركة النشطة. |
| duplicate_action | 409 | same | A corrective action for this finding already exists for this assignee. | يوجد إجراء تصحيحي لهذه الملاحظة لنفس المسؤول بالفعل. |
| cannot_deactivate_owner | 409 | same | The Platform Owner cannot be deactivated. | لا يمكن تعطيل مالك المنصة. |
| operator_invitation_required | 409 | same | This address has no account yet. Issue a platform invitation to it first, then add the operator. | لا يوجد حساب لهذا البريد الإلكتروني بعد. أصدر دعوة من المنصة إليه أولاً، ثم أضف المشغّل. |
| person_not_found / entitlement_not_found / operator_not_found / invitation_not_found | 404 | same | Nothing in this company matches the address or the module key you gave. | لا يوجد في هذه الشركة ما يطابق البريد الإلكتروني أو مفتاح الوحدة الذي أدخلته. |
| ambiguous_person / ambiguous_entitlement / ambiguous_operator / ambiguous_invitation | 409 | same | More than one record matches what you gave. Choose the record by its id. | أكثر من سجل يطابق ما أدخلته. اختر السجل بمعرّفه. |

Display copy: every field a person reads is bilingual (`…En`/`…Ar`) or a stable key with the values to compose it.
Two shapes changed for that reason and are documented in `docs/journey-display-copy.md`: the HSE overview's
`interventionQueue[]` sends `dueDate` + `daysUntilDue` from the database plus a `dueBucket` (`overdue`|`today`|`in_days`)
computed here, instead of a formatted English `dueLabel`, and Company Home's `activity[]` carries the person the database
resolved (`actorName`, `actorInitials`, `actorRole`, all null when none resolves) plus `summaryEn/summaryAr`. `GET /v1/reports/definitions`
is bilingual in every field. Capability and module names carry the catalogue's Arabic (`capabilityLabelAr`,
`capabilityNameAr`, `nameAr`) beside the key that identifies them (`capabilityKey`, `capabilityName`, `moduleKey`): show
the Arabic name as the label and the key as small secondary text. `label_ar` is NOT NULL in the catalogue, the module
list and the feature list, so a null in one of those fields is a catalogue bug, not a state to design around. A test
compares every capability and module key this API references against a checked-in copy of the database catalogue and
fails the build on any key without an Arabic name; see `docs/journey-display-copy.md`.

`GET /v1/access-rules/catalogue` (read-only, guarded like `GET /v1/access-rules`): the capability catalogue the access
screen offers, so a capability can be named instead of shown as a raw key. Each item is
`{permissionKey, moduleKey, featureKey, labelEn, labelAr, moduleLabelEn, moduleLabelAr}`, with the catalogue's `label`,
`label_ar`, `module_label` and `module_label_ar` passed through untouched and the keys kept as identifiers. The module's
name comes on each row, so the client needs no module map of its own. The database decides who may read it (platform operators and company
superadmins) and refuses everyone else with `permission_catalog_not_allowed`, which answers 403 `capability_denied`.

List order: every list in the new surface is ordered by a date or by its record order with an id as the tiebreak, never
by a code string as the primary key, because a four-digit sequence code (`INS-2026-1000`) sorts before a three-digit one.
The library catalogue is recently-updated first (`updated_at desc`, code as tiebreak) and the CSV exports are ordered by
the record's own date (`Date`, `RaisedDate`, `DueDate`) with the code as the tiebreak inside one day, whatever order the
database function returns.

Two response shapes the runner depends on: `POST /v1/inspections` answers `{id, code, status, responses, revision}` and
`PUT /v1/inspections/:id/responses` answers `{savedAt, answeredCount, totalCount, revision}`. Start and save both move the
row's revision and the database functions do not return it, so the routes read it back: send that `revision` with the
next save, and a stale one answers 409 `stale_revision`.

### Forms
| DB name or Backend code | HTTP | Body code | UI text (EN) | UI text (AR, draft) |
|---|---|---|---|---|
| form_not_found / form_version_not_found | 404 | same | This form or version no longer exists. | هذا النموذج أو الإصدار لم يعد موجودًا. |
| form_revision_conflict | 409 | same | Someone else changed this form. Reload and try again. | قام شخص آخر بتعديل هذا النموذج. أعد التحميل وحاول مرة أخرى. |
| form_locked_in_approval | 423 | same | This form is waiting for approval and cannot be edited. | هذا النموذج بانتظار الموافقة ولا يمكن تعديله. |
| form_status_transition_not_allowed | 409 | same | This form cannot move to that status from where it is now. | لا يمكن نقل النموذج إلى هذه الحالة من وضعه الحالي. |
| form_status_unchanged | 409 | same | The form is already in that status. | النموذج بالفعل في هذه الحالة. |
| form_content_change_requires_draft | 409 | same | Only a draft can be edited. Make a new draft first. (A published form is edited in place on staging, and a retired form refuses the edit with form_status_transition_not_allowed; this code is left for a direct table write and for archived forms.) | يمكن تعديل المسودة فقط. أنشئ مسودة جديدة أولًا. |
| form_insert_must_be_draft | 409 | same | A new form must start as a draft. | يجب أن يبدأ النموذج الجديد كمسودة. |
| form_not_in_approval | 409 | same | This form is not waiting for approval. | هذا النموذج ليس بانتظار الموافقة. |
| form_approver_must_differ_from_author | 403 | same, message = DB hint | You wrote this form, so someone else must approve it. (Show the server message if present.) | أنت كاتب هذا النموذج، لذلك يجب أن يوافق عليه شخص آخر. (اعرض رسالة الخادم إن وُجدت.) |
| form_publish_requires_approval | 403 | same | Publishing needs an approval first. | النشر يتطلب موافقة أولًا. |
| form_unretire_not_permitted | 403 | same | You are not allowed to un-retire forms. | غير مسموح لك بإعادة تفعيل النماذج. |
| form_unretire_version_mismatch | 409 | same | This form changed after it was published, so it cannot be un-retired as it is. | تغيّر هذا النموذج بعد نشره، لذلك لا يمكن إعادة تفعيله كما هو. |
| form_not_permitted / form_approve_not_permitted / form_retire_not_permitted | 403 | same | You are not allowed to do this with forms. | غير مسموح لك بهذا الإجراء على النماذج. |
| form_validation_failed | 422 | same | The form has errors. Fix the marked questions. | يحتوي النموذج على أخطاء. صحّح الأسئلة المحددة. |
| question_type_not_supported | 422 | same | One question type is not supported. | أحد أنواع الأسئلة غير مدعوم. |
| definition_too_large / too_many_questions | 422 | same | The form is too large. Remove some questions. | النموذج كبير جدًا. احذف بعض الأسئلة. |
| form_change_note_required / form_return_reason_required / form_reason_required | 422 | same | Write a short reason first. | اكتب سببًا قصيرًا أولًا. |

### Inspections and reviews
| DB name or Backend code | HTTP | Body code | UI text (EN) | UI text (AR, draft) |
|---|---|---|---|---|
| inspection_not_found | 404 | same | This inspection does not exist, or you cannot see it. | هذا التفتيش غير موجود أو لا يمكنك رؤيته. |
| inspection_revision_conflict / inspection_review_stale (40001, P0409) | 409 | same | This inspection was changed by someone else. Reload it. | تم تعديل هذا التفتيش من قبل شخص آخر. أعد تحميله. |
| inspection_not_reviewable | 409 | same | This inspection is not waiting for review. | هذا التفتيش ليس بانتظار المراجعة. |
| inspection_not_returned | 409 | same | This inspection was not returned, so it cannot be resubmitted. | لم تتم إعادة هذا التفتيش، لذلك لا يمكن إعادة إرساله. |
| inspection_not_reassignable | 409 | same | This inspection can no longer be reassigned. | لا يمكن إعادة إسناد هذا التفتيش بعد الآن. |
| inspection_approved_immutable | 409 | same | An approved inspection cannot be changed. | لا يمكن تغيير تفتيش تمت الموافقة عليه. |
| inspector_unchanged | 409 | same | That person is already the inspector. | هذا الشخص هو المفتش بالفعل. |
| self_review_not_allowed | 403 | same | You cannot review your own inspection. | لا يمكنك مراجعة تفتيشك الخاص. |
| inspection_review_not_permitted | 403 | same | You are not allowed to review this inspection. | غير مسموح لك بمراجعة هذا التفتيش. |
| review_not_independent (DB 079 draft, 42501) | 403 | same | You cannot decide this review: you are not independent of this inspection. | لا يمكنك اتخاذ قرار في هذه المراجعة: لست مستقلاً عن هذا التفتيش. (machine draft, needs native Arabic review) |
| cannot_reassign_own_inspection | 403 | same | You cannot reassign your own inspection. | لا يمكنك إعادة إسناد تفتيشك الخاص. |
| inspector_not_in_tenant | 422 | same | That person is not a member of this company. | هذا الشخص ليس عضوًا في هذه الشركة. |
| inspector_no_site_access | 422 | same | That person has no access to this site. | ليس لهذا الشخص صلاحية الوصول إلى هذا الموقع. |
| flag_unknown_question | 422 | same | A flagged question is not in this inspection. | أحد الأسئلة المحددة غير موجود في هذا التفتيش. |
| flags_only_on_return | 422 | same | Questions can only be flagged when returning an inspection. | لا يمكن تحديد أسئلة إلا عند إعادة التفتيش. |
| reason_too_short | 422 | same | The reason is too short. Add more detail. | السبب قصير جدًا. أضف المزيد من التفاصيل. |
| reply_invalid (Backend, sync submit: reply is not text or is over 2000 characters; the whole batch is refused, body has clientOpId) | 400 | same | The reply must be text of at most 2000 characters. | يجب أن يكون الرد نصًا لا يزيد عن 2000 حرف. |
| duplicate_client_op_id (Backend, sync: two ops in one batch share a clientOpId; whole batch refused, body has clientOpId) | 400 | same | Two changes in this upload have the same id. Send each change once. | يوجد تغييران في هذا الرفع لهما المعرّف نفسه. أرسل كل تغيير مرة واحدة. |
| invalid_uuid (Backend, sync start: payload.siteId or payload.templateId is not a uuid; body has field and clientOpId) | 400 | same | The place or the form in this change is not valid. | المكان أو النموذج في هذا التغيير غير صالح. |
| sync_log_cap_reached (Backend, from DB 073 draft) | 429 | same | Too many changes were sent. Wait a minute and try again. | تم إرسال عدد كبير من التغييرات. انتظر دقيقة ثم حاول مرة أخرى. |
| no_independent_reviewer (DB 075 draft: resubmit route gives 409 {code}; sync submit gives rejected with reason no_independent_reviewer, no `blocking`, retry after a reviewer is added) | 409 | same | This inspection cannot be sent yet: no other active reviewer is available to review it. Ask a manager to assign a reviewer. | لا يمكن إرسال هذا التفتيش بعد: لا يوجد مراجع نشط آخر لمراجعته. اطلب من المدير تعيين مراجع. (machine draft, needs native Arabic review) |
| resubmit_no_real_change (DB 076 draft, replaces reply_required_when_unchanged; resubmit route 22023 -> 422; sync: op reason, SY001. The DB detail listing the unchanged flagged ids is not passed on) | 422 | same | Nothing changed on the flagged questions. Change at least one flagged answer before resubmitting. | لم يتغير شيء في الأسئلة المحددة. غيّر إجابة واحدة على الأقل من الأسئلة المحددة قبل إعادة الإرسال. (machine draft, needs native Arabic review) |
| reopen_not_available | 501 | same | Reopening is not available yet. | إعادة الفتح غير متاحة بعد. |

### Sync results (HTTP 200, read results[].status and reason; never show the raw reason)
| DB name or Backend code | HTTP | Body code | UI text (EN) | UI text (AR, draft) |
|---|---|---|---|---|
| template_version_retired_or_missing | 200 | reason | This form is no longer available to you. (Also shown when only the create permission is held.) | هذا النموذج لم يعد متاحًا لك. (يظهر أيضًا عند امتلاك صلاحية الإنشاء فقط.) |
| assignment_revoked | 200 | reason | This inspection was reassigned. Your changes were not saved. | تمت إعادة إسناد هذا التفتيش. لم يتم حفظ تغييراتك. |
| site_access_lost | 200 | reason | You no longer have access to this site. | لم يعد لديك صلاحية الوصول إلى هذا الموقع. |
| inspection_already_submitted / inspection_returned | 200 | reason | This inspection was already submitted or returned. Reload it. | تم إرسال هذا التفتيش أو إعادته بالفعل. أعد تحميله. |
| revision_conflict | 200 | reason | This inspection changed on the server. Reload it. | تغيّر هذا التفتيش على الخادم. أعد تحميله. |

### Schedules
| DB name or Backend code | HTTP | Body code | UI text (EN) | UI text (AR, draft) |
|---|---|---|---|---|
| schedule_not_found | 404 | same | This schedule does not exist, or you cannot see it. | هذا الجدول غير موجود أو لا يمكنك رؤيته. |
| schedule_revision_conflict | 409 | same | This schedule was changed by someone else. Reload it. | تم تعديل هذا الجدول من قبل شخص آخر. أعد تحميله. |
| schedule_already_cancelled | 409 | same | This schedule is already cancelled. | هذا الجدول ملغى بالفعل. |
| schedule_version_unchanged | 409 | same | The schedule already uses the latest form version. | الجدول يستخدم بالفعل أحدث إصدار من النموذج. |
| cannot_reassign_own_schedule | 403 | same | You cannot reassign your own schedule. | لا يمكنك إعادة إسناد جدولك الخاص. |
| template_not_published / template_retired | 422 | same | This form is not published, so it cannot be scheduled. | هذا النموذج غير منشور، لذلك لا يمكن جدولته. |
| reviewer_not_in_tenant | 422 | same | The reviewer is not a member of this company. | المراجع ليس عضوًا في هذه الشركة. |
| reviewer_same_as_inspector | 422 | same | The reviewer and the inspector must be different people. | يجب أن يكون المراجع والمفتش شخصين مختلفين. |
| schedule_timezone_invalid / schedule_frequency_invalid / schedule_interval_invalid / schedule_due_days_invalid / schedule_title_invalid | 422 | same | One of the schedule settings is not valid. Check the marked field. | أحد إعدادات الجدول غير صالح. تحقق من الحقل المحدد. |
| schedule_frequency_not_allowed | 422 | same | This repeat type is not available. Choose daily, weekly or monthly. | نوع التكرار هذا غير متاح. اختر يوميًا أو أسبوعيًا أو شهريًا. |
| inspection_cancelled | 409 | same | This inspection was cancelled with its schedule. It cannot be changed. Nothing will be retried. | تم إلغاء هذا التفتيش مع جدوله. لا يمكن تعديله ولن تتم إعادة المحاولة. |
| schedule_start_in_past | 422 | same | The start date cannot be in the past. | لا يمكن أن يكون تاريخ البدء في الماضي. |
| schedule_end_before_start | 422 | same | The end date must be after the start date. | يجب أن يكون تاريخ الانتهاء بعد تاريخ البدء. |
| schedule_start_too_far / schedule_end_too_far (DB 088: start > 2 years ahead or end > 20 years after start) | 422 | same | The start or end date is too far in the future. | تاريخ البدء أو الانتهاء بعيد جدًا في المستقبل. |

### Evidence (spec only until DB 068 is on TEST)
| DB name or Backend code | HTTP | Body code | UI text (EN) | UI text (AR, draft) |
|---|---|---|---|---|
| evidence_not_found / evidence_target_missing | 404 | same | The file or the inspection it belongs to was not found. | لم يتم العثور على الملف أو التفتيش التابع له. |
| evidence_not_pending | 409 | same | This upload is already finished. | اكتمل رفع هذا الملف بالفعل. |
| payload_mismatch (DB evidence_payload_mismatch) | 409 | same | This upload id was already used for a different file. | تم استخدام معرّف الرفع هذا لملف مختلف. |
| evidence_scan_required / evidence_scan_state_invalid | 409 | same | The file is still being checked. Try again soon. | لا يزال الملف قيد الفحص. حاول مرة أخرى قريبًا. |
| evidence_pending_expired | 409 | same | The upload took too long. Upload the file again. | استغرق الرفع وقتًا طويلًا. ارفع الملف مرة أخرى. |
| evidence_object_missing | 409 | same | The file did not finish uploading. Upload it again. | لم يكتمل رفع الملف. ارفعه مرة أخرى. |
| evidence_object_changed (DB 084/090: stored object id or eTag changed after Worker scan) | 409 | same | The file changed after it was checked. Upload it again. | تغيّر الملف بعد فحصه. ارفعه مرة أخرى. |
| evidence_supersede_invalid | 409 | same | This file cannot be replaced. | لا يمكن استبدال هذا الملف. |
| evidence_request_id_reused | 409 | same | This upload id was already used. Start the upload again. | تم استخدام معرّف الرفع هذا من قبل. ابدأ الرفع من جديد. |
| evidence_ref_invalid (DB 076 draft, DE decision; final hash pending. Resubmit route: 22023 -> 422 {code}; sync answers/submit: op reason, SY001) | 422 | same | One of the attached files does not belong to this inspection, or it was replaced or rejected. Remove it and attach the file again. (Client rule, DB 076 draft: the check runs on EVERY answers autosave of a draft or returned inspection, so if an attached file later becomes rejected or replaced, every later save fails with this code until its id is removed from the answer. The UI must show which question holds it and let the user remove the id; the Backend does not name the question.) | أحد الملفات المرفقة لا يخص هذا التفتيش، أو تم استبداله أو رفضه. أزله وأرفق الملف مرة أخرى. (machine draft, needs native Arabic review) |
| evidence_ref_duplicate (DB 076 draft, same routes) | 422 | same | The same file is attached to two questions. Attach it to one question only. | تم إرفاق الملف نفسه بسؤالين. أرفقه بسؤال واحد فقط. (machine draft, needs native Arabic review) Client rule, DB 076 draft: checked on every answers autosave, so a duplicate id blocks every later save until one of the two ids is removed; the UI must show both questions and let the user remove one. |
| evidence_not_available (DB only; the download route has no Backend scan gate and no `scanStatus` in the body, the DB refuses an unavailable file before any key is returned) | 409 | same | This file is not available to download. | هذا الملف غير متاح للتنزيل. |
| evidence_infected | 422 | same | The file was blocked because it may contain a virus. | تم حظر الملف لأنه قد يحتوي على فيروس. |
| evidence_hash_mismatch / evidence_hash_invalid / evidence_content_mismatch / evidence_object_mismatch | 422 | same | The file changed or was damaged during upload. Upload it again. | تغيّر الملف أو تضرر أثناء الرفع. ارفعه مرة أخرى. |
| evidence_detected_mime_invalid / evidence_mime_mismatch / evidence_type_not_allowed / evidence_type_blocked / evidence_archive_refused | 422 | same | This file type is not allowed. | نوع هذا الملف غير مسموح. |
| evidence_name_invalid / evidence_size_invalid | 422 | same | The file name or size is not valid. | اسم الملف أو حجمه غير صالح. |
| evidence_inspection_full / evidence_inspection_bytes_exceeded / evidence_submission_too_large (code submission_too_large) | 422 | same | This inspection has reached its limit of files or total size. | وصل هذا التفتيش إلى الحد الأقصى لعدد الملفات أو حجمها الإجمالي. |
| evidence_file_too_large / evidence_photo_too_large | 413 | same | This file is too large (limits: photo 10 MB, file 25 MB, 100 MB per inspection). | هذا الملف كبير جدًا (الحدود: صورة 10 ميغابايت، ملف 25 ميغابايت، 100 ميغابايت لكل تفتيش). |
| file_too_large (Backend, POST /v1/evidence/intents) | 422 | same | This file is too large (limits: photo 10 MB, file 25 MB, 100 MB per inspection). | هذا الملف كبير جدًا (الحدود: صورة 10 ميغابايت، ملف 25 ميغابايت، 100 ميغابايت لكل تفتيش). |
Note: `file_too_large` (Backend, 422) and `evidence_photo_too_large` / `evidence_file_too_large` (DB, 413) are the SAME limit (photo 10 MB, PDF 25 MB) with two names. The Backend check runs first, before any DB call, so the UI normally sees `file_too_large` with 422. Per the 068 draft text I hold (v3, not v5), the DB names are raised by the row trigger when the intent row is inserted, not at confirm; if they ever arrive, they come as 413. The UI must handle all three codes with the one text above and must not rely on the status number (422 vs 413) to tell them apart. The 068 v5 text has not been read by me.

### Evidence file names, types and totals in the Backend (LOCAL DRAFT, mocked only, 068 not applied)
Status: limits are photo 10 MB, PDF 25 MB, 100 MB total per inspection (the DB is the final gate for the total), 20 files per inspection (temporary, same as the DB and the UI). Allowed types: JPG, JPEG, PNG and PDF only. HEIC is closed: .heic and .heif names and the types image/heic and image/heif are refused, whatever the name or declared type.
- What the Backend checks at POST /v1/evidence/intents (declared data only): the file name extension must be jpg, jpeg, png or pdf (else 422 `evidence_type_not_allowed`, same name as the DB); the mime type (lower-cased, parameters dropped) must be image/jpeg, image/png or application/pdf (else 422 `unsupported_type`; this includes every image/heic and image/heif) and must match the extension (else 422 `evidence_mime_mismatch`). A `.heic` or `.heif` name is `evidence_type_not_allowed`. Size: photo 10 MB, PDF 25 MB (413/422 as before). The 20-file limit is one constant (`maxFilesPerSubmission`); the usage-based total check stays OFF (`evidenceFlags.usageRpc`) until reviewed.
- **The Backend never receives the file bytes, so none of this proves the content is really a JPEG, PNG or PDF.** Content proof is the DB scan path (`scan_detected_mime`, `evidence_content_mismatch` at confirm). No scanner exists yet, so nothing confirms today (`evidence_scan_required`).
- Client rule: upload to Storage with the `mimeType` returned by the intent as the Content-Type. DB 068 compares the stored object's mimetype with that value at confirm (`evidence_object_mismatch`).
- Totals: the DB trigger is the only race-safe enforcement (20 files and 100 MB per inspection, 068). The Backend can add an early 422 (`evidence_inspection_full`, `evidence_inspection_bytes_exceeded`) from a draft read RPC `api.evidence_usage(p_tenant_id uuid, p_linked_type text, p_linked_id uuid, p_supersedes uuid default null)` returning `{inspectionId, count, bytes, maxFiles, maxBytes}` (for an action or follow-up with no inspection: `{inspectionId:null,count:0,bytes:0,maxFiles:null,maxBytes:null}`, null means no limit) with the trigger's own predicate, callable with the user's token (permission-checked, not service_role; DE redraft). That RPC does not exist in any migration I hold. For a replacement the Backend passes `supersedes` so the DB leaves that row out. The Backend flag `evidenceFlags.usageRpc` is OFF; while off, the Backend does not call it. The file count has no Backend default until the owner decides it; the DB value is used when the RPC returns one.


### Details on the 076 errors (DB 076 v3 migration text; v4 adds the evidence id; draft, not on TEST)
The DB writes DETAIL as a JSON array text with snake_case keys. The Backend reads only these keys and returns ids only; any other text is dropped.
- Resubmit route, 422: `{"code":"evidence_ref_invalid","details":[{"questionId":"photo1","evidenceId":"<uuid>"}]}` (also evidence_ref_duplicate). `evidenceId` appears only when the DB sends it (v4); `details` is absent when the DB sends nothing usable.
- Resubmit route, 422: `{"code":"resubmit_no_real_change","details":{"questionIds":["q1","q3"]}}` (the flagged questions still unchanged; no `details` when no flagged questions exist).
- Sync (HTTP 200): the op result is passed through exactly as the DB writes it, NOT renamed: `{status:"rejected", reason:"evidence_ref_invalid", errors:[{"code":"evidence_ref_invalid","question_id":"photo1","detail":"<evidence uuid, v4>"}]}`, and for resubmit_no_real_change `errors:[{"code":"resubmit_no_real_change","detail":"q1,q3"}]` (comma separated question ids). The UI must read `question_id` and `detail` there.
- Not proven: whether PostgREST carries the DETAIL into `details` for the api.inspection_resubmit route (22023 path); mocked tests only.


## UI must know (from the role audit, mocked; see role-audit.md)
- My Work: send `mine=true` on GET /v1/inspections. Without it the site read key returns every inspection at the site. The filter uses the token's user id; the caller cannot choose another. mine is not an access control.
- Sync returns HTTP 200 even when ops are rejected. Read results[].status and reason, never the HTTP code alone.
- template_version_retired_or_missing is also what an employee with only the create key gets. Do not tell the user "template retired" without checking their keys.
- A non-manager reassigning an inspection or schedule gets 404 (not found), not 403. The UI cannot tell "not allowed" from "does not exist"; show one neutral message.
- Employees without findings read or manage see findings as [] and cannot read their own back. Keep findings from the sync result.
- A manager cannot start an inspection for someone else through sync. Work reaches an inspector by schedule or reassign. Whether that changes is Mohamed's decision.

## Limits: request body size and the Vercel limit
- Vercel Functions accept request bodies up to 4.5 MB by default (413 FUNCTION_PAYLOAD_TOO_LARGE above that); 20 MiB is an opt-in Public Beta. Sources: https://vercel.com/docs/functions/limitations and https://vercel.com/docs/errors/function_payload_too_large (changelog: https://vercel.com/changelog/vercel-functions-now-support-request-bodies-up-to-20mib). Checked from public docs on 2026-11-28.
- Our limits are all lower: Express body parser 1 MB on POST /v1/inspections/sync and 100 KB on every other route; the sync service refuses above 900,000 bytes (413 payload_too_large) before any DB call; the DB's own text limit for p_ops is 1,048,576 bytes. So the platform limit is never the first one hit and nothing needs changing.
- No Backend route takes a file body: evidence goes by signed URL, and sync photoRefs are labels, not bytes. A route that took file bytes would hit 4.5 MB first.

## Rate limits and the token cache (local, mocked tests only)
- Limits: 300 requests per minute per IP and 100 per minute per session (hash of the bearer token). Both must pass. Requests with no token count against the IP only. HTTP 429 when exceeded. Counters live in the memory of ONE server instance (on Vercel each warm function instance counts alone), so this limits bursts and is not a global quota. A real global limit needs shared storage (Mohamed/infra decision).
- Auth cache: AUTH_CACHE_TTL_SECONDS (0 to 60, default 0 = OFF). When set, a token that Supabase Auth has verified is remembered in memory for that many seconds (never longer than the token's own exp, never a failure, hash key, max 1000 entries). Cost: a signed-out or revoked session still passes for up to that long. Turning it on is Mohamed's decision; no env change is made by the code.


## Unknown query parameters
Routes with a query DTO (the list routes) answer 400 for an unknown parameter. Routes without one (capabilities, compare, reviews, history, findings, versions, evidence download) IGNORE unknown parameters and answer as if they were absent (200). The UI must not rely on a 400 there.

## Requirement changes that touch the API (context only; not an approval record)
- New yearly schedules are refused: POST /v1/schedules with frequency yearly is 400 (daily, weekly, monthly only). Existing yearly rows are still returned by the read routes; nothing is deleted. Back in when he approves the requirement.
- Retire is the only way to take a template out (archived refused at the API; not end to end until a real-DB test, un-retire included): POST /v1/forms/:id/status accepts retired and draft only; archived is 400. A reason is mandatory for retired (DB). Un-retire = status draft, if the DB allows that transition from retired (not verified, no real-DB test).
- DB side, not done in the Backend: critical flag with no review stage routes to the company's Default Reviewer Role or blocks the send (the DB today forces a final_reviewer stage and has no default-reviewer concept); schedule cancel keeps future empty drafts as Cancelled with reason and date (069 rework); 150-question counting (instructions not counted, repeat group once).

## Digits (design recommendation, NOT decided by Mohamed; local branch feat/digits-normaliser, mocked tests only)
- The Backend accepts Arabic-Indic (٠-٩) and Persian (۰-۹) digits in NUMBER and DATE fields it validates itself and turns them into ASCII before validation: limit, offset, expectedRevision, bytes, interval, dueAfterDays, path/query version numbers (version, from, to), and the dates startDate, endDate, dueFrom, dueTo. The DB always receives ASCII digits and ISO dates (YYYY-MM-DD); responses already use ASCII digits and ISO dates.
- Not touched: free text (titles, replies, reasons, change notes), and typed answers inside sync or form payloads (a number or date answer): that normalisation belongs to the DB function that knows the question type (DE) or the client.
- A value that is not a clean whole number after conversion (for example "١٢٣abc", "١.٥", or an empty string) is still 400. Small behaviour change: the old converter also accepted forms like "1e3" or an empty string as a number; those are now refused.
- Tests: src/ascii-digits.http.spec.ts (mocked network; proves what is sent to the DB, not what the DB stores).
- Exact behaviour (probed): whole numbers: "20", "٢٠", "۲۰" and " 5 " (spaces trimmed) are accepted; "٠٥" is 5; refused with 400: "1e3", "" (empty), "+5", "0x10", "1.5", "١.٥", the Arabic decimal separator "٣٫٥", more than 15 digits, any letters after digits ("١٢٣abc"), negative values where the field has a minimum. Dates: only YYYY-MM-DD with ASCII or Arabic-Indic/Persian digits and an ASCII hyphen; "2027/01/15", "٢٠٢٧/٠١/١٥" (slash) and a Unicode minus "−" are 400; impossible dates (2027-02-31) are 400. JSON numbers are unchanged.
- Behaviour change: an empty string for a number field (for example `?limit=`) used to become 0 and pass; it is now 400. Same for "1e3" (was 1000). Clients must omit the field instead of sending it empty.

## Un-retire (DB 077, DRAFT by DE, not on TEST; Backend mocked only)
- POST /v1/forms/:id/status accepts `retired` and `published`. `published` un-retires a retired template to Published on the SAME version row (no new version, nothing re-approved). The DB refuses it from any other state (409 form_status_transition_not_allowed), without the retire permission (403 form_unretire_not_permitted, hse.forms.retire), or when the template differs from its latest approved version (409 form_unretire_version_mismatch). A reason is not required to un-retire. `draft` and `archived` are 400 at the API.
- Un-retire existing assignments: unaffected by this route (retire stops new assignments only; per 077 test U14 (DE, local)).
- History: the DB writes audit action hse.form_templates.status.published with summary.event = "unretired" (a plain publish has no event key; summary also has from, to, version, reason). The History screen shows "Un-retired" from that key. Read (UI/DE read, per DE): view api.v_audit_events (id, workspaceId, actorId, action, recordType, recordId, summary, at), filtered by recordType = 'hse.form_templates' and recordId = the template id; RLS needs hse.audit.read. The Backend has no route for this and adds none unless DE says so.

## Evidence header check on confirm (DRAFT, flag OFF, mocked only)
`evidenceFlags.contentCheck` is false. When it is on, `POST` confirm first reads the first 4096 bytes of the stored object with the caller's token and compares the file header with the file name. This is a header check only. It is not a virus scan and it does not show the file is complete or safe.
- It is not enforceable by the Backend alone: `api.evidence_confirm` can be called by an authenticated user directly. Only the DB scan path (`scan_state`, written by a service-role-only function) can gate confirmation.
- Needs, both not available: DE's `api.evidence_get_pending(p_tenant_id uuid, p_evidence_id uuid)` (DE draft step 083, not applied anywhere), and a Storage read policy for the uploader's own pending object (not approved, not on TEST).
- Outcomes: header matches the name, go on to the DB confirm. Row already confirmed (retry), go straight to the DB confirm. Mismatch or empty object: 422 `evidence_content_mismatch`, the pending row is discarded, no confirm. Row not pending (other): 409 `evidence_not_pending`. Object missing: 409 `evidence_object_missing`. Other read or answer errors: 502.
- A discarded row leaves the object in Storage. No cleanup owner exists yet.

## Evidence after the 084 and 085 drafts (DRAFT text, not on TEST, not applied, mocked only)
Read from DE's local v3 texts of 084 and 085 (signatures from the migration text). Where this section differs from the evidence notes above, this section is the newer reading; it still describes drafts.
- **Order changes: scan before confirm.** A separate Worker identity (`sentriq_evidence_worker`, see `worker/README.md`) reads the stored object, hashes it, checks the type, and records the result with `evidence_worker_report_scan` (clean, infected or type_rejected, with sha256, size, detected mime, object id and etag). `api.evidence_confirm` then needs a clean Worker result AND a client sha256 equal to the Worker's sha256. The client must wait until the scan state is `clean` before it calls confirm. The Backend cannot record a scan result and holds no Worker secret.
- **"clean" means type verified only.** The draft Worker checks the file header against the declared type. It is not a malware scan. No malware engine exists.
- **Status function.** `api.evidence_get_status` is in 084 (uploader only; `scanState` is `not_scanned`, `clean` or `rejected`; `evidence_not_found` for every other caller or id). The route `GET /v1/evidence/:id?tenantId=<uuid>` passes `api.evidence_get_status(p_tenant_id, p_evidence_id)` through (`{ id, status, scanState, fileName, sizeBytes }`). Note: the UI client must supply `?tenantId=<uuid>` just like `GET /v1/evidence/:id/download?tenantId=<uuid>`.
- **Size limits.** `evidence_photo_too_large` and `evidence_file_too_large` are raised when the intent is created.
- **100 MB and 20 files scope.** The totals count the inspection's own evidence plus the evidence of its findings. Follow-up and action evidence is NOT counted. This is a gap, reported to DE. The final gate is the database; the Backend usage check stays OFF (`evidenceFlags.usageRpc` false).
- **Unique storage key.** 084 adds a global unique constraint on `storage_key`. A duplicate is not yet mapped by the Backend; DE has to name the error.
- **Retention (draft 085).** Pending 24 hours, Temporary, Orphaned and Rejected 7 days, Infected 30 days inside Quarantine. `evidence_worker_cleanup` with the dry-run flag lists what would be removed; a real call also rejects expired pending rows.
- **Nothing here is run.** No route on this page has been run against a real database or Storage.

## Timeouts (all routes)

Every database call attempt gives up after 3 s, the identity check after 2.5 s and a Storage call after 3 s, so one request stays inside the 10 s function limit. A database timeout answers 504 `database_timeout` with `outcomeUnknown: true`. For a read this is safe to repeat. For a WRITE the change may still have been applied: re-read the record (its revision) before sending the write again; do not treat it as a plain failure. `GET /v1/me/capabilities` without a valid `tenantId` answers 400 `invalid_tenant_id`.

Sync (`POST /v1/inspections/sync`) has no cap on the NUMBER of operations in a call; the only cap is the body size (900,000 bytes, 413 `payload_too_large`). A large batch can run longer than 3 s and answer 504 `database_timeout`. Send small batches. After a 504 resend the SAME batch unchanged: the DB replays operations it already applied by `clientOpId`, so the repeat is safe. Do not change the payload of a reused `clientOpId`.

## List paging, mine and review tasks (package 1 draft; not deployed)

- `mine=true` means inspections whose inspector is the caller: the Backend reads the caller's own membership id (`api.v_memberships`, id = the token user, workspaceId = the tenant) and filters `inspectorMembershipId` on `v_inspections`. It costs one extra small read per request. A caller with no readable membership in the tenant gets `[]`. It is not "review tasks".
- Review tasks come from `GET /v1/inspections/review-queue`; `assignedToMe` means the reader holds the review key (it can include the reader's own submissions). It is not an exact assigned list.
- Cursor: the `X-Next-Cursor` header holds only the last row's (updatedAt, id) position. It is not bound to a tenant or to filters, so a client keeps the same filters for the whole walk. A replayed cursor with other filters or another tenant is accepted and the request still carries the current tenant and filters, so row-level security decides what is visible. It is a position, not a snapshot: a row whose updatedAt changes during a walk can move, repeat or be skipped. On the list route a cursor page is read as two range queries (the rest of the cursor's updatedAt group, then older rows), so one page is two reads and not one atomic snapshot.
- Not proven on TEST or staging: the effect of these changes on the mine=true timeout. Scratch plans (PG16, not TEST) show deep keyset pages still take seconds at 5,000 rows.

