# Real-DB route test plan (TEST project only) - PLAN, nothing here has been run

Status: plan only, NOT approved to run. Revision 2 (Reviewer notes a to i applied).
Status (original): plan only. Every row below is "not proven" until it is run against TEST and the result is attached. Jest and the mocked HTTP tests do not prove any of this (they never touch a database).
Run only after: the DB steps below are applied on TEST by the process in the owner's relayed decisions (Telegram 30191513/14, 30679820); the Reviewer says YES to this plan and to the exact runner; the parent relays the go; and the owner approves the test accounts, the JWT hand-over and the FORM_CO1 row (NOT approved yet). This document grants nothing.

## Rules for the run
- Base: the Backend built from a named commit, running locally (not deployed), pointed at TEST with the anon key. No service-role key. User JWTs come from test users signed in through the normal auth flow; the runner never creates users or writes auth tables.
- Fixtures: QA Co 1 = 991c4017-5906-416c-9081-04d93923ca46, QA Co 2 = 8be466fa-897f-4c3a-a77b-b312926d5b8b (cross-company checks). Users: owner, admin, manager, reviewer 1, reviewer 2, inspector, inspector-other-site, outsider (no membership), and one user of QA Co 2. Exact accounts to be named by QA.
- Test data is created through the API only and carries a title prefix `rt-<date>-`. Cleanup is by the DB side (DE) with a reviewed script; the runner deletes nothing and never touches audit rows.
- Each step is read-after-write: call, then read back through a GET route, then (read-only SQL via the approved read-only path) check the row. Record status, body code, and the migration list before and after.
- Stop on the first unexpected 5xx. No retries of conflicts (P0409/40001 are 409).
- Report: per route, request, status, code, pass/fail, plus the head and tree hash of the Backend. Say "real DB" only for what actually ran.

## Step order (follows the DB order in the owner's relayed decisions, Telegram 30191513/14, 30679820)
Needs 058/059 (already on TEST): forms.
Needs 060, 061, 062, 064 (each applied separately): inspection start/answers/findings/submit paths, review, history, reasons.
Needs 067 then 072 as a pair: evidence and sync.
Needs 068, 069, 070, 071 (each separate): schedules, occurrences, review queue.
Needs 073: sync hardening, own step.
Which migration owns each function is taken from DE's names file (names_all-dc850f8a.txt) and must be re-checked by DE against the final catalog before the run. Cells marked (verify) are my reading, not confirmed.

## Routes (37 decorators found in src, incl. /health; 36 API routes + health)
| # | Route | DB object | Needs | Key real-DB checks (expected) |
|---|---|---|---|---|
| 1 | GET /health | none | none | 200 without a token |
| 2 | GET /v1/me/capabilities | capabilities (verify) | 057-059 | 200 per role; 401 no token |
| 3 | POST /v1/authorize | authorize check (verify) | 057-059 | allowed/denied matches role; outsider denied |
| 4 | GET /v1/forms | forms list (verify) | 058 | own company only; QA Co 2 user sees none of Co 1 |
| 5 | POST /v1/forms/validate | form_validate | 058 | valid and invalid payloads; 150-question cap rule (verify DB counts instructions out, repeat group once) |
| 6 | POST /v1/forms | form_create_draft | 058/059 | 201 id; outsider 403 |
| 7 | GET /v1/forms/:id | read (verify) | 058 | 200 own, 404 other company |
| 8 | PUT /v1/forms/:id | form_save_draft | 058 | revision +1; stale revision 409 |
| 9 | POST /v1/forms/:id/submit | form_submit_for_approval | 058/060 (verify) | 204; submitter cannot approve |
| 10 | POST /v1/forms/:id/return | form_return_to_draft | 058 | 204; reason required |
| 11 | POST /v1/forms/:id/approve | form_approve_publish | 058 | independent approver only; creator, last editor, submitter refused; company with no other reviewer cannot publish |
| 12 | POST /v1/forms/:id/status | form_set_status | 058/064 | retired needs reason; published (un-retire, 077 draft) path; draft refused by API (400); archived refused by API (400); retired keeps existing assignments |
| 13 | POST /v1/forms/:id/clone | form_clone | 058 | new draft, independent |
| 14 | GET /v1/forms/:id/versions | read | 058 | list in order |
| 15 | GET /v1/forms/:id/versions/:v | form_version_get | 058 | content equals published |
| 16 | GET /v1/forms/:id/compare | form_compare_versions | 058 | diff between two versions |
| 17 | POST /v1/inspections/sync | inspection_sync | 061/062/064/067/072/073 | start, answers, findings, submit, attach_evidence ops; client op id replay; revision conflict 409 keeps server state; 5000 rows/user/hour cap gives 429; whole-batch 400 cases; offline replay of a queued batch |
| 18 | GET /v1/inspections | v_inspections | 061 | company filter; inspector sees own |
| 19 | GET /v1/inspections/review-queue | v_review_queue | 070 | reviewer sees own stage; overdue = due date passed and stage not done |
| 20 | GET /v1/inspections/:id | v_inspections | 061 | 200 own, 404 other company |
| 21 | GET /v1/inspections/:id/reviews | v_inspection_reviews | 062 | decisions in order |
| 22 | GET /v1/inspections/:id/history | v_inspection_history | 062 | every decision kept, incl. after resubmit |
| 23 | GET /v1/inspections/:id/findings | v_findings | 062/070 | findings with photo refs |
| 24 | POST /v1/inspections/:id/review | inspection_review_decide | 062 | approve/return/reject; inspector cannot review own; critical flag with 0 stages routes to Default Reviewer Role or blocks (DB gap today) |
| 25 | POST /v1/inspections/:id/reassign | inspection_reassign | 062 | reviewer swap |
| 26 | POST /v1/inspections/:id/resubmit | inspection_resubmit | 062 | a flagged change resumes at the returning stage; any unflagged change restarts at stage 1; no real change = 422 resubmit_no_real_change; history kept |
| 27 | POST /v1/inspections/:id/reopen | reopen function (DB not on TEST) | not scheduled | not testable until DE confirms a function and step |
| 28 | POST /v1/evidence/intents | evidence_create_intent | 064/067 (verify) | allowed types jpeg/png/pdf; heic, heif, webp and video refused; size limits |
| 29 | POST /v1/evidence/:id/confirm | evidence_confirm | 067 | confirm after upload; scan state |
| 30 | POST /v1/evidence/:id/discard | evidence_discard | 067 | 204; not after submit |
| 31 | GET /v1/evidence/:id/download | evidence_get_download | 067 | clean file ok; unscanned refused 409; locked form 423 |
| 32 | GET /v1/schedules | read | 069 | company filter |
| 33 | POST /v1/schedules | schedule_create | 069 | daily/weekly/monthly ok; yearly refused at API (400) and DB still accepts yearly (DB block owed) |
| 34 | POST /v1/schedules/:id/cancel | schedule_cancel | 069 (rework) | future empty drafts become Cancelled with reason and date, not deleted; started inspections untouched. Current 069 does not do this |
| 35 | POST /v1/schedules/:id/reassign | schedule_reassign | 069 | inspector swap on future occurrences |
| 36 | POST /v1/schedules/:id/upgrade | schedule_upgrade | 069 | template version upgrade |
| 37 | GET /v1/occurrences | read | 069 | occurrences in range |
| 38 | POST /v1/inspections/:id/resubmit | inspection_resubmit | 076 (draft) | flagged question unchanged and an unflagged answer changed = 422 resubmit_no_real_change; check the 422 response body has `details.questionIds` (route is camelCase; not proven that PostgREST carries DETAIL) |
| 39 | POST /v1/inspections/:id/resubmit | inspection_resubmit | 076 (draft) | flagged answer changed (nothing else) = 200, resumes at the returning stage |
| 40 | POST /v1/inspections/:id/resubmit | inspection_resubmit | 076 (draft) | flagged and unflagged both changed = 200, restarts at stage 1 |
| 41 | POST /v1/inspections/:id/resubmit | inspection_resubmit | 076 (draft) | returned inspection, flagged question unchanged except the same file re-uploaded = 422 resubmit_no_real_change (confirming a second copy is allowed; the refusal comes at resubmit; needs DE's fix) |
| 41b | POST /v1/inspections/sync (submit op) | inspection_sync | 076 (draft) | same case as 41 = HTTP 200 with reason resubmit_no_real_change in the per-op result |
| 42 | POST /v1/inspections/sync (answers) and resubmit | inspection_sync, inspection_resubmit | 076 (draft) | the same evidence id in two questions: 422 evidence_ref_duplicate on the resubmit route; HTTP 200 with reason evidence_ref_duplicate in the per-op result on sync; check the 422 response body has `details` with `questionId` (and `evidenceId` once v4 exists); on sync the per-op `errors[]` stays snake_case (`question_id`, `detail`) |

Row count: 37 including /health and route 27, plus rows 38-42 (076 draft cases, not part of the step-058 run); DE and QA should agree the list that counts as "the 36".

## Cross-cutting proofs the owner asked for
- Offline: a queued batch (start, answers, evidence ref, submit) replayed in one /sync call after a gap; duplicate replay is idempotent; conflict shows server version, unsent answers kept.
- Evidence on the real path: intent, upload to storage, confirm, scan state, download, plus the refused types.
- History: after return and resubmit every decision still reads back.
- Tenant isolation: each read and write route tried with the QA Co 2 user and the outsider.
- 069 data safety: take a backup of scheduling data before 069; after the tests, prove rollback does not lose test-created data (or list what it loses).

## Open items before this can run
1. DE's final route-to-function-to-migration list (my "verify" cells).
2. QA names the test accounts and who holds the tokens (never pasted in chat).
3. Decision on how the runner reaches TEST with user JWTs (anon key and test-user logins) - needs its own approval.
4. DB-side gaps: critical-flag Default Reviewer Role or block; 069 cancel rework; 150-question counting; un-retire; 069 still accepts yearly.

## Revision 2 (REVIEW 293 notes)
a) Test accounts and data. Creating test users, logins or data on TEST is NOT approved. Nothing below runs until Mohamed approves it, and the approval must name: the account method (existing QA accounts with JWTs obtained by the owner of each account and handed over through the vault, never in chat, OR new users created by the DB side through the normal auth flow; the Backend and runner never write auth tables), the data the API will create, and the cleanup. Until then the runner (scripts/real-db-routes.mjs) only lists cases (--dry).
b) What stays on TEST after a run. API-created rows are not deletable by the API. Audit rows cannot be deleted and stay for good (inspection history, form version history, schedule audit, sync log rows, evidence rows). Draft templates, inspections, schedules and occurrences created with the `rt-<date>-` prefix stay unless DE ships a cleanup script. Cleanup script: owner DE; it must be SELECT-previewable first, scoped to the prefix and the two QA companies, must skip audit rows, and the Reviewer reviews it before it runs. Backend runs no cleanup.
c) Rows 29 and 31 (evidence confirm/download). There is no scanner and no report_scan caller, so a clean file cannot be produced. Expected result: confirm leaves the file unscanned; download is refused 409 evidence_not_available (scanStatus unscanned). This tests the refusal only. It is NOT counted as proof that evidence works end to end. Row 28 (intent) and row 30 (discard) are tested for real.
d) Row 17 cap (DB 073, draft): 5000 sync-log rows per user, tenant and hour (DB default; verify against the DB 073 file and whether it is a setting). Test: a dedicated test user and company, ops sent in batches until the cap; expect the call that crosses the cap to fail whole with HTTP 429 code sync_log_cap_reached and Retry-After 60, and the rows from that call not saved (read back). Cost: about 5000 log rows that stay on TEST (audit-like, not deletable), so it uses a throwaway user and needs its own approval. Also check the 429 mapping with a smaller cap only if DE exposes a setting; until read, marked (verify).
e) 074. Rows 33 and 34 (schedule create/cancel) run only after 074 (the 069 rework) is applied; never against old 069. Row 33 also checks that yearly is refused by the DB once 074 says so (today only the API refuses it). 074 content is not seen by me; listed as (verify).
f) Per step, only the routes that step enables, then the read-only verification (golden compare + migration list) before the next step. The runner takes a --step argument (058, 060, 061, 062, 064, 067-072, 068, 069-074, 070, 071, 073) and refuses cases of other steps. No run-everything-at-the-end.
g) Pass criteria: exact HTTP status AND exact code in the body (401 unauthorized, 403 forbidden, 404 for another company's id, 409 conflict, 422 validation codes, 429 sync_log_cap_reached), plus one DB row read back via the approved read-only path (the SQL wrapper path, not the API under test). Before and after each case the runner records the Backend head and tree and the migration list from the read-only path (the list is pasted into the report by the person running the SQL; the runner itself has no DB access).
h) Expected FAIL until DE changes: row 12 (un-retire retired -> draft: DB transition not confirmed; and the rule that retire keeps existing assignments); row 26 (resubmission rule: only flagged questions edited resumes at the returning stage, other change restarts at stage 1; not in DB today); row 24 critical flag with 0 stages (Default Reviewer Role / block). Listed as expected-fail and reported as gaps, not as passes.
i) Rollback of 069/074 loses cancel reasons and dates (and the Cancelled draft rows) created after the change; and any schedule and occurrence data created in tests. The report must say what a rollback loses; a data backup of scheduling tables is taken before 069/074 (DE's step, not Backend).

## Revision 3 (REVIEW 295)
- Runner fixes (scripts/real-db-routes.mjs): (1) BASE_URL must be http://127.0.0.1 or http://localhost, else refused. (2) Live mode needs RUN_APPROVED to equal exactly `rt-step-<step>` (e.g. rt-step-058); any other value stays DRY. (3) Migration list: the plan now says per STEP, not per case: before and after each step the list is taken with the approved read-only wrapper and passed in as --migrations-before / --migrations-after; the runner refuses to go live without both, and records their sha256 and line counts in results.json (the runner has no DB access). (4) Every case carries `src`, the Backend source or Jest case its expected status and code come from.
- Two expectations in rev 2 were wrong and are corrected: no token gives 401 with message `bearer_token_required` and NO `code` field (full-pipeline.http.spec.ts:60), not code `unauthorized`; and an outsider listing forms gets 200 with an empty list (forms.service.ts list has no 403 path, RLS filters), not 403. The outsider case now expects 200 and an empty array, to be confirmed by the run. Other codes: other company's form id is 404 `form_not_found` (form-errors.ts:32); a refused DB permission is 403 `forbidden`; sync cap is 429 `sync_log_cap_reached` (sync.service.ts:100).
- Runner logic was exercised only against a fake local HTTP server (5 of 5 pass there). That proves the runner code, not the Backend or TEST. Not run on TEST.
- Case forms-status-archived-api-refusal needs a real FORM_CO1 on TEST, which is a created row and needs Mohamed's approval (as does any test account or JWT). Until then it is DRY only.

## Proposal: independent-reviewer count for the UI
Need: the UI must show, before a template is sent for approval, whether the company has at least one independent authorized reviewer (not the creator, last editor or submitter), because a company without one cannot publish.
Where it should come from: the DB, not the Backend (the Backend holds no service-role key and cannot see other members' permissions). Proposal for DE: a read function or view in api, for example `api.form_approval_eligibility(p_tenant_id, p_template_id)`, security invoker or definer with the caller check, returning only `{independentReviewerCount: int}` (no names, no ids) computed with the same rule as form_approve_publish (permission key from 059, status active, excluding the template's creator, last editor and submitter, and the caller). The Backend would add it to the capabilities response as `formApproval.independentReviewerCount` (per template via a small GET, or per tenant in /v1/me/capabilities for the tenant-wide part) and map it in docs and UI types. A count of 0 means: show "assign an independent reviewer" and disable send. This is a proposal; nothing is built, DE owns the function, and the UI must still rely on the DB refusing the approval (the count is a hint, not the gate).

## Revision 4 (REVIEW 296)
- Runner: file hashes use node:crypto (no shell). A missing JWT file for any role gives "refused: JWT file for role X missing" before any request and still writes results.json (with a `refused` field). Tested below.
- The runner cannot tell that the local Backend points at TEST. The check is the before/after migration files: for step 058 they must show 057-059 and nothing else of ours (no 060+), and the Backend is started with the TEST project ref and keys read from a vault file, never typed or pasted. A mismatch means the run is void.
- Outsider list: expected "200 + empty array" is a guess about the shape. Backend code returns the v_forms rows array unchanged (list() returns the select result, no wrapper or interceptor found in src), so an empty list should be []; this is still marked CONFIRM and is not counted as a pass until the real shape is seen.
- Reviewer-count design conditions (for DE, not Backend): count only; callable only by a member who may see the template; one shared private helper with form_approve_publish; tests for 0, 1, 2, inactive member, other tenant, and the caller; new migration 075 after 074 with its own rollback, hashes, golden, review and approval step; not before the queued TEST steps.

## Revision 5: expected response and evidence needed, per route (PLAN ONLY, NOTHING RUN, no route has a real run)
Purpose: for each of the 36 data routes (plus /health), the success answer the code gives, the failure cases to try, and the three kinds of evidence a real run must attach: API (status, body code, a copy of the response), DB (a read-back through the approved read-only path, not through the route under test) and Storage (only where files are involved). A mocked or jest result never fills a cell. "Blocked by" names what must exist on TEST first. Success statuses are read from the controllers: POST without an explicit code answers 201 (forms create, clone, schedules create); the rest as listed.
| # | Route | Expected success | Failure cases to try (status, code) | API evidence | DB evidence | Storage | Blocked by |
|---|---|---|---|---|---|---|---|
| 1 | GET /health | 200, no token | none | status + body | none | none | a running instance |
| 2 | GET /v1/me/capabilities | 200 profile | 401 no token; other company | one response per role | v_memberships row matches | none | test users |
| 3 | POST /v1/authorize | 200 {allowed} | 400 bad body; 401 | allowed true and false cases | none beyond role rows | none | test users |
| 4 | GET /v1/forms | 200 array | 400 unknown query; Co 2 user sees none of Co 1 | list per role | v_forms count by company | none | test users |
| 5 | POST /v1/forms/validate | 200 | 422 form_validation_failed, too_many_questions, definition_too_large | valid + invalid | none (no write) | none | test users |
| 6 | POST /v1/forms | 201 {id} | 403 form_not_permitted; 400 | response id | row exists, status draft, revision 1 | none | test users + approved test data |
| 7 | GET /v1/forms/:id | 200 | 404 form_not_found (other company) | both | none | none | row from 6 |
| 8 | PUT /v1/forms/:id | 200 | 409 form_revision_conflict; 409 form_content_change_requires_draft; 423 form_locked_in_approval | revision +1 | revision read back | none | row from 6 |
| 9 | POST /v1/forms/:id/submit | 204 | 422 form_change_note_required; 409 | status | status in_approval | none | row from 6 |
| 10 | POST /v1/forms/:id/return | 204 | 422 form_return_reason_required; 409 form_not_in_approval | status | status draft, reason stored | none | row in approval |
| 11 | POST /v1/forms/:id/approve | 200 {version} | 403 form_approver_must_differ_from_author; 403 form_publish_requires_approval | version | version row, publisher differs | none | row in approval + 2nd user |
| 12 | POST /v1/forms/:id/status | 204 | 422 form_reason_required; 409 form_status_transition_not_allowed; 403 form_retire_not_permitted; un-retire only after 077 | status | status + history event | none | published row |
| 13 | POST /v1/forms/:id/clone | 201 {id} | 404 | new id differs | independent draft row | none | published row |
| 14 | GET /v1/forms/:id/versions | 200 array | 404 | list order | v_form_versions match | none | published row |
| 15 | GET /v1/forms/:id/versions/:v | 200 | 404 form_version_not_found | content | equals stored version | none | published row |
| 16 | GET /v1/forms/:id/compare | 200 | 404; 400 | diff | none | none | two versions |
| 17 | POST /v1/inspections/sync | 200 {results[]} | whole batch 400 (duplicate_client_op_id, invalid_uuid, reply_invalid); 413 payload_too_large; 429 sync_log_cap_reached; per-op rejected reasons; replay gives duplicate | every result | inspection, answers, findings, sync log rows | photo refs only with real evidence | 060-062, 067, 072, 073 applied; evidence for photo case |
| 18 | GET /v1/inspections | 200 array | 400 unknown query | per role | v_inspections count | none | 061 data |
| 19 | GET /v1/inspections/review-queue | 200 array | other company empty | reviewer vs inspector | view result | none | 070 |
| 20 | GET /v1/inspections/:id | 200 | 404 inspection_not_found | both | row | none | 061 data |
| 21 | GET /v1/inspections/:id/reviews | 200 array | 404 | order | v_inspection_reviews | none | 062 |
| 22 | GET /v1/inspections/:id/history | 200 array | 404 | order, resubmit kept | v_inspection_history | none | 062 |
| 23 | GET /v1/inspections/:id/findings | 200 array | inspector without the permission gets [] | per role | v_findings | none | findings data |
| 24 | POST /v1/inspections/:id/review | 200 | 403 self_review_not_allowed, review_not_independent; 409 inspection_revision_conflict, inspection_not_reviewable; 422 reason_too_short | decision per stage | review row + stage | none | 062, submitted inspection, reviewers |
| 25 | POST /v1/inspections/:id/reassign | 200 | 403 cannot_reassign_own_inspection; 409 inspector_unchanged, inspection_not_reassignable; 422 inspector_no_site_access | new revision | inspector changed | none | 062 |
| 26 | POST /v1/inspections/:id/resubmit | 200 | 422 resubmit_no_real_change (+ `details` unproven); 409 inspection_not_returned, no_independent_reviewer | resume stage | history flags | none | 062, 075, 076, returned inspection |
| 27 | POST /v1/inspections/:id/reopen | 501 reopen_not_available | none | status + body | confirm no DB call and no change | none | no DB function: cannot be proven working |
| 28 | POST /v1/evidence/intents | 200 intent | 422 unsupported_type (heic, heif, empty), evidence_type_not_allowed, evidence_mime_mismatch, file_too_large, video_not_allowed; DB limits 21st file and 101st MB | each refusal, no DB row for Backend refusals | pending row; no row for refusals | no object created by refusals | 068 v5 |
| 29 | POST /v1/evidence/:id/confirm | 200 | 409 evidence_scan_required / evidence_pending_expired; 422 evidence_object_mismatch, evidence_hash_mismatch, evidence_content_mismatch | answer | row state | stored object size and mimetype | 068 v5 + Storage upload |
| 30 | POST /v1/evidence/:id/discard | 204 | 409 evidence_not_pending; 403 forbidden | status | row discarded | object still present (no cleanup by the Backend) | 068 v5 |
| 31 | GET /v1/evidence/:id/download | 200 signed link | 409 evidence_not_available (unscanned, infected, quarantined); 423 locked | answer; link opens once; link expires | clean state | real file downloaded, hash equal | Worker (084/085) and R19 |
| 32 | GET /v1/schedules | 200 array | 400 unknown query | per role | v_schedules | none | 069 |
| 33 | POST /v1/schedules | 201 | 400 yearly; 422 schedule_*; 403 | response | schedule + generated drafts | none | 069/074 |
| 34 | POST /v1/schedules/:id/cancel | 200 | 409 schedule_revision_conflict, schedule_already_cancelled; 422 reason_too_short | counts | drafts Cancelled, not deleted | none | 074 |
| 35 | POST /v1/schedules/:id/reassign | 200 | 403 cannot_reassign_own_schedule; 409 inspector_unchanged | counts | inspector on future occurrences | none | 069 |
| 36 | POST /v1/schedules/:id/upgrade | 200 | 409 schedule_version_unchanged; 422 template_not_published | version | pinned version | none | 069 |
| 37 | GET /v1/occurrences | 200 array | 400 unknown query | range | v_occurrences | none | 069 |
Evidence-file cases that need real files (rows 28 to 31), all TEST, after Worker: clean JPEG, PNG, PDF (accepted, downloadable, hash equal); a text file renamed .jpg (Worker rejects: detected type mismatch, no link ever); an infected-test string file (quarantined, not reachable by any role, 30-day retention is the Worker's job); an empty file; a .heic file and a declared image/heif (refused at intent, no row); a wrong Content-Type at upload; the 21st file; the 101st MB; confirm twice; discard a pending file; an expired pending file (24 h) and Temporary/Orphaned/Rejected (7 d) cleanup, evidence from the Worker side.
The 429 case (row 17 cap and the per-IP and per-session limit) is NOT deterministic on Vercel: the counters live in the memory of one function instance, so a test can only prove 429 when the run hits one warm instance (for example against the local Backend). A missing 429 on a deployed instance is not a failure of the Backend and a 429 there is not guaranteed.
Every cell above is "not run". The 36 count: rows 2-37 = 36 data routes plus row 1 /health; rows 38 to 42 and 41b are in the Routes table near the top of this file (076 draft cases that repeat routes 17 and 26); they are extra cases, not routes.
