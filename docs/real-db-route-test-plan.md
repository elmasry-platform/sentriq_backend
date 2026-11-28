# Real-DB route test plan (TEST project only) - PLAN, nothing here has been run

Status: plan only. Every row below is "not proven" until it is run against TEST and the result is attached. Jest and the mocked HTTP tests do not prove any of this (they never touch a database).
Run only after: the DB steps below are applied on TEST by the approved, Reviewer-gated process; the Reviewer says YES to this plan and to the exact runner; and the parent relays the go. This document grants nothing.

## Rules for the run
- Base: the Backend built from a named commit, running locally (not deployed), pointed at TEST with the anon key. No service-role key. User JWTs come from test users signed in through the normal auth flow; the runner never creates users or writes auth tables.
- Fixtures: QA Co 1 = 991c4017-5906-416c-9081-04d93923ca46, QA Co 2 = 8be466fa-897f-4c3a-a77b-b312926d5b8b (cross-company checks). Users: owner, admin, manager, reviewer 1, reviewer 2, inspector, inspector-other-site, outsider (no membership), and one user of QA Co 2. Exact accounts to be named by QA.
- Test data is created through the API only and carries a title prefix `rt-<date>-`. Cleanup is by the DB side (DE) with a reviewed script; the runner deletes nothing and never touches audit rows.
- Each step is read-after-write: call, then read back through a GET route, then (read-only SQL via the approved read-only path) check the row. Record status, body code, and the migration list before and after.
- Stop on the first unexpected 5xx. No retries of conflicts (P0409/40001 are 409).
- Report: per route, request, status, code, pass/fail, plus the head and tree hash of the Backend. Say "real DB" only for what actually ran.

## Step order (follows the approved DB order)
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
| 12 | POST /v1/forms/:id/status | form_set_status | 058/064 | retired needs reason; draft (un-retire) path; archived refused by API (400); retired keeps existing assignments |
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
| 26 | POST /v1/inspections/:id/resubmit | inspection_resubmit | 062 | only flagged questions edited resumes at returning stage; other change restarts at stage 1; history kept |
| 27 | POST /v1/inspections/:id/reopen | reopen function (DB not on TEST) | not scheduled | not testable until DE confirms a function and step |
| 28 | POST /v1/evidence/intents | evidence_create_intent | 064/067 (verify) | allowed types jpeg/png/heic/pdf; webp and video refused; size limits |
| 29 | POST /v1/evidence/:id/confirm | evidence_confirm | 067 | confirm after upload; scan state |
| 30 | POST /v1/evidence/:id/discard | evidence_discard | 067 | 204; not after submit |
| 31 | GET /v1/evidence/:id/download | evidence_get_download | 067 | clean file ok; unscanned refused 409; locked form 423 |
| 32 | GET /v1/schedules | read | 069 | company filter |
| 33 | POST /v1/schedules | schedule_create | 069 | daily/weekly/monthly ok; yearly refused at API (400) and DB still accepts yearly (DB block owed) |
| 34 | POST /v1/schedules/:id/cancel | schedule_cancel | 069 (rework) | future empty drafts become Cancelled with reason and date, not deleted; started inspections untouched. Current 069 does not do this |
| 35 | POST /v1/schedules/:id/reassign | schedule_reassign | 069 | inspector swap on future occurrences |
| 36 | POST /v1/schedules/:id/upgrade | schedule_upgrade | 069 | template version upgrade |
| 37 | GET /v1/occurrences | read | 069 | occurrences in range |

Row count: 37 including /health and route 27; DE and QA should agree the list that counts as "the 36".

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
