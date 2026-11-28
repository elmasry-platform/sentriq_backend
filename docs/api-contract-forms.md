# Forms and inspections API contract (staging, draft)

All routes: `Authorization: Bearer <user JWT>`. The backend forwards the JWT; PostgreSQL RLS and api.* guards decide. No service key.

## Templates (M01/M02)
| Route | DB call | Success |
|---|---|---|
| GET /v1/forms?tenantId | api.v_forms | 200 list |
| GET /v1/forms/:id | api.v_forms | 200 |
| POST /v1/forms/validate {tenantId,...} (needs hse.forms.read) | form_validate | 200 error list (empty = valid) |
| POST /v1/forms | form_create_draft | 201 {id} |
| PUT /v1/forms/:id | form_save_draft (expectedRevision) | 200 |
| POST /v1/forms/:id/submit | form_submit_for_approval | 204 |
| POST /v1/forms/:id/return | form_return_to_draft (expectedRevision, reason) | 204 |
| POST /v1/forms/:id/approve | form_approve_publish | 200 {version} |
| POST /v1/forms/:id/status | form_set_status (expectedRevision, status, reason: mandatory for retired/archived, else 422 form_reason_required) | 204 |
| POST /v1/forms/:id/clone | form_clone | 201 {id} |
| GET /v1/forms/:id/versions | api.v_form_versions (no snapshot body) | 200 list |
| GET /v1/forms/:id/versions/:n | form_version_get | 200 snapshot |
| GET /v1/forms/:id/compare?from&to | form_compare_versions | 200 |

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

## Evidence (M05) - DB pieces pending (DE 062): evidence_create_intent, evidence_confirm, evidence_get_download
- POST /v1/evidence/intents: per-file checks in API (image 10 MB, pdf 25 MB, no video, jpeg/png/webp/pdf only) then DB (aggregate 100 MB, authz, client-id idempotency). Same clientEvidenceId + same sha256 = same row; different sha256 = 409 payload_mismatch.
- POST /v1/evidence/:id/confirm {sha256}: marks uploaded; scan_status starts pending/quarantined.
- GET /v1/evidence/:id/download: 423 evidence_not_available until scan_status=clean; then a 10-minute signed link signed with the user's own token (storage RLS applies). Invisible row: 404; forbidden: 403.
- Undecided: max files per submission, scanner vendor.

## Schedules and occurrences (M07) - DB pieces pending (DE 064): v_schedules, v_occurrences, schedule_create, schedule_cancel, schedule_reassign
- POST /v1/schedules (published template only, pinned to the version at creation; timezone = IANA zone, due date computed in it), GET /v1/schedules, POST /v1/schedules/:id/cancel {reason}, POST /v1/schedules/:id/reassign {assigneeMembershipId, reason}, GET /v1/occurrences?tenantId&status.
- Occurrence uniqueness key schedule_id + occurrence_date (DB), so scheduler retries create no duplicates. Overdue is derived in the DB. Retired template: 422 template_retired for new schedules; existing occurrences stay pinned. Scheduler trigger (Vercel cron vs pg_cron) is undecided (Mohamed).

## Return routing (Mohamed 27729263, hybrid)
A returned submission resumes at the returning stage only if every changed answer is one of the flagged questions; if any unflagged answer changed it restarts at stage 1. Return reason is always mandatory; flags optional. Each resubmission is a new history event that records which answers changed. The DB (M04, DE) enforces and stores this; src/policy/policy.ts holds the reference function and tests the API vectors.

## Mohamed's decisions that touch the API (27761103, 27764778)
- Return: reason mandatory. Changed answers are computed SERVER-SIDE from stored answers, never from the client body. Resume at returning stage only if all changed answers are flagged, else stage 1. Unchanged resubmission: resumes at returning stage, written reply of at least 10 characters required (422 reply_required_when_unchanged), history flag `resubmitted_without_change`. History stores the changed question ids per resubmission.
- Hidden answers: dropped from submission, validation and scoring, kept on the device. Submit audit records which questions were dropped and the rule that hid them. If a hidden question has a finding, hiding needs explicit confirmation (request field `confirmHiddenFindings`) and the finding is kept, never deleted silently. DB/RPC (DE M03).
- Template approval: creator, last editor and submitter cannot approve (DB, done in 058 fixup 2); not applied to inspections. Approve permission: superadmin by default, delegable to a functional role by the superadmin only. Preview before approval is optional; opening it is written to audit and never blocks approve.
- Reopen (inspections.reopen, separate key): only from approved, reason mandatory, creates a NEW revision, keeps the original approval in history, notifies earlier approvers. Optional hard lock after N days. Planned: POST /v1/inspections/:id/reopen {reason}. DB: DE M04.
- Schedules stay pinned to their version. Mandatory-upgrade option for critical changes: only for schedules not yet started, with notification, never changes a delivered inspection. Planned: POST /v1/schedules/:id/upgrade {toVersion, reason}.
- Evidence: 10/25/100 MB, no video, 10-minute links, executable files blocked, virus scan, client-side compression keeping a hash of the original, resumable chunked upload. Allowed types pending Mohamed: policy says jpeg/png/webp/pdf, brief says JPEG/PNG/HEIC/PDF. MIME sniffing and the 100 MB aggregate are enforced by the DB/scanner, not by this API (the API only checks the declared type and per-file size).
- Stage chain 0-3 frozen at publish; a finding with severity critical forces at least one review stage whatever the template says (DB).
- Single approver mode: enabled by the platform operator only, active only while fewer than 2 eligible members, every self-approval stamped self-approved. External guest approver option. DB/operator, later.

## Review, resubmit, reopen (M04) - DB pending (DE): api.inspection_review_decide(p_id, p_expected_revision, p_decision, p_reason), api.inspection_resubmit(p_id, p_expected_revision, p_reply), api.inspection_reopen(p_id, p_expected_revision, p_reason) (name proposed)
- POST /v1/inspections/:id/review {expectedRevision, decision: approve|return, reason, flaggedQuestionIds?}. The API sends the DB strings "approved" / "returned" as p_decision. Errors (DB names): 403 self_review_not_allowed / inspection_review_not_permitted, 404 inspection_not_found, 409 inspection_not_reviewable, 409 inspection_revision_conflict (DB P0409 inspection_revision_conflict or inspection_review_stale), 422 flag_unknown_question / flags_only_on_return / reason_too_short, 503 busy_retry (lock timeout).
- POST /v1/inspections/:id/resubmit {expectedRevision, reply}: routing per hybrid rule from STORED answers; 422 reply_required_when_unchanged.
- POST /v1/inspections/:id/reopen {expectedRevision, reason}: separate privilege, only from approved, new revision, 403 reopen_not_permitted, 409 inspection_not_approved.
- Evidence intent also accepts originalSha256 and originalBytes (original before compression). Schedules: frequency daily|weekly|monthly|yearly, interval 1..52; reason_too_short = 422.

### Round-3 notes
- review: `reason` optional on approve, required (min 5) on return; `flaggedQuestionIds` (max 300) only with return (422 flags_only_on_return otherwise), passed to the DB as p_flagged_question_ids.
- The DB computes return routing and changed answers; src/policy/policy.ts is the executable spec used for test vectors and for a parity test against the DB function.
- Schedules: one-off ("once") frequency is deliberately out (brief: daily, weekly, monthly, yearly). A one-off inspection is a normal assignment, not a schedule.

## DEPLOY ORDER (hard rule)
Do NOT deploy this backend to any environment until every object in `src/db-contract.ts` marked `pending` exists on that environment's database (M03 inspection_sync = 061, M04 review/resubmit/reopen incl. `p_flagged_question_ids` = 062, M05 evidence = 063, M07 schedules = 065). Applied on TEST today: 057, 058, 059. A contract test fails if the code calls a DB object missing from the manifest. No live backend deploy is approved.

## Scripts (QA / Reviewer)
- `scripts/check-db-contract.sql`: read-only, run as DB admin; lists which manifest objects exist. `scripts/check-db-contract.mjs`: same through the PostgREST OpenAPI, needs a signed-in user token in SUPABASE_USER_JWT (anon cannot read it).
- `scripts/isolation-check.mjs`: criterion 5 cross-company checks with each user's own session (env in the file header). All mutations are expected to be refused, so a pass changes no data.

## Operations note: stuck transactions

Recommendation (not applied, needs approval): set `idle_in_transaction_session_timeout` (for example 30 s) on the API role so an abandoned client transaction cannot hold the `for update` row lock on a form and queue later calls. DE's lock_timeout (3 s) in the RPCs makes waiting calls fail fast instead of hanging.


## Sync findings op and error codes (DB 067)
Op `findings`: `{clientOpId, op:"findings", inspectionId, expectedRevision, findings:[{id uuid, questionId?, title 1-200, description? max 4000, priority low|medium|high|critical, photoRefs? max 10}], removeFindingIds:[uuid], confirmHiddenQuestionIds:[text], deviceNowAtSend?}`. `deviceNowAtSend` must be ISO 8601 with Z or an offset (else 400). An op `tenantId` different from the batch `tenantId` is refused (400 tenant_mismatch).
The endpoint answers HTTP 200 with one result per op. Finding errors are NOT HTTP codes: a rejected op is `{status:"rejected", reason:"validation_failed", errors:[{code, question_id, detail}]}`. Codes: finding_id_required, finding_title_invalid, finding_description_invalid, finding_priority_invalid, finding_unknown_question, finding_on_hidden_question, finding_photo_refs_invalid, finding_id_conflict, finding_not_removable, too_many_findings. Applied: `{status:"applied", revision, findingIds, removedFindingIds}`. A rejected op does not move the revision: send the next op with the same expectedRevision. Other reject reasons are passed through as the DB sends them (site_access_lost, assignment_revoked, inspection_already_submitted, payload_mismatch, revision_conflict, inspection_returned, not_permitted, previous_op_rejected, op_not_supported, op_malformed).
Whole-call failures: 403 forbidden, 409 inspection_revision_conflict, 503 busy_retry (Retry-After: 1), 502 database_error.

## Route status vs the database (as of DE contract 060-067)
| Route | DB function | Status |
|---|---|---|
| forms (11 routes) | api.form_* | on TEST (057-059), argument names verified against the live catalog. DB 064 (conflict SQLSTATE P0409, lock timeout 55P03, status_unchanged, reason rule) is NOT on TEST: there the form conflict is still SQLSTATE 40001 until 064 is applied. The API maps by message name (form_revision_conflict), so it works with either code |
| POST /v1/inspections/sync | api.inspection_sync(p_ops) | in DE contract 061/067, NOT on TEST |
| POST /v1/inspections/:id/review | api.inspection_review_decide | in DE contract 062, NOT on TEST |
| POST /v1/inspections/:id/resubmit | api.inspection_resubmit | in DE contract 062, NOT on TEST |
| POST /v1/inspections/:id/reopen | none (DE has inspection_reassign only) | SPEC ONLY, no DB function |
| evidence routes (intent, confirm, download) | none in 060-067 | SPEC ONLY, no DB function (TEST has an older api.confirm_evidence(p_tenant_id, p_evidence_id), a different shape) |
| schedules routes | none in 060-067 | SPEC ONLY, no DB function |
Resubmit errors: 409 inspection_not_returned, 404 inspection_not_found, 422 reply_required_when_unchanged (SQLSTATE 23514). inspection_not_reassignable is mapped to 409 (a state conflict like inspection_not_reviewable; there is no API route for reassign yet).

**Read "tests pass" with this:** the jest run reports 7 SKIPPED specs on purpose. They are the signature checks for functions that do not exist in the database yet, so these routes are NOT proven to work: `inspection_reopen`, `evidence_create_intent`, `evidence_confirm`, `evidence_get_download`, `schedule_create`, `schedule_cancel`, `schedule_reassign` (spec names in src/pending-rpc-signatures.spec.ts, one `it.skip` each, driven by `verified:false` in test/fixtures-rpc-signatures-pending.json). Planned DB names for these are not final.
Spec-only routes must not be part of any deploy, QA or acceptance claim until a DB function exists and its signature is added to test/fixtures-rpc-signatures-pending.json (verified:true).
