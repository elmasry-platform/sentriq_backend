# First TEST run, after DB 068 to 071 are applied

Written from the Backend code and DE's files. NOTHING here has been run. It is a plan for the day Mohamed approves the apply (relayed by the parent) and the DB owner has applied 060 to 071 on TEST (ekwimtbmfouiobjwpuev). No deploy: run the Backend locally (`npm run build && npm start`) with TEST's URL and anon key, never the service-role key. Calls with a token use QA's fixture users (QA holds the sessions; the Backend never sees a password). Stop at the first unexpected answer, write down the status, the `code` and the step, and do not retry past it.

Reading an answer: a 502 `database_error` means the Backend called a DB function or view that is missing, has another signature, or raised a name nobody mapped. It is never a "pass". A 500 is a Backend bug. Any body that contains raw DB text, a stack, a token or hidden answers is a failure.

## 0. Before the first call
**069 version.** Schedules are tested against 069 v7 (hash d5bb78fb3b, rollback 0f77a5f8e6 as named by DE; the hash type is DE's). Before the first schedule call, compare the hash of the applied file with those, and read the live signatures of schedule_create/cancel/reassign/upgrade and the columns of v_schedules and v_occurrences. I read the v7 patch (tip cab5f74, 0002 patch): the four api.schedule_* signatures, the return keys of schedule_create (scheduleId, revision, version, generated), the columns of v_schedules and v_occurrences, and all 20 error names match the Backend mapping and fixtures, no code change needed. Measured on my extraction of the patch (not DE's hash type): sha256 prefix 42c46a3b62 over the whole extracted text, so compare by DE's own method. New in v7 and NOT used by the Backend: `api.schedule_generate_run(p_schedule_id uuid default null)` returns {created: n}, execute for service_role only. There is no Backend route and no job runner for it (not decided by Mohamed). Any difference found on TEST in a signature, a returned key or an error name is a Backend change to make first.

**Request awaiting Mohamed (NOT approved, NOT run).** One read-only statement to confirm how `auth.uid()` is defined in TEST: `select pg_get_functiondef('auth.uid()'::regprocedure)`. It reads a function definition only. Run it only if Mohamed approves, through an approved route, and never paste any key or token with it. Why: every RLS rule and every api.* function relies on auth.uid() reading the forwarded user token.

**Target check (before ANY real run).** Print only the HOST of the SUPABASE_URL the local Backend was started with, for example `node -e "console.log(new URL(process.env.SUPABASE_URL).host)"`, never the anon key or any token. Compare it by eye with `ekwimtbmfouiobjwpuev.supabase.co`. Anything else: stop. The live-check script's CONFIRM_TARGET is a second guard, not a replacement for this.

**Approvals.** Sections 3, 5 and 6 CREATE rows on TEST (inspections, sync operations, schedules and occurrences, evidence rows and files). Each needs Mohamed's own approval for TEST data, relayed by the parent, limited to QA Co 1 (991c4017-5906-416c-9081-04d93923ca46) and QA Co 2 (8be466fa-897f-4c3a-a77b-b312926d5b8b) and their fixture users. Sections 1, 2 and the live-check script only read. The read-only SQL in step 1 below runs only through an already approved route; no service-role key appears in any message, file or command.

1. (read-only SQL) Check the objects exist: functions inspection_sync, inspection_review_decide, inspection_resubmit, inspection_reassign, schedule_create/cancel/reassign/upgrade, evidence_create_intent/confirm/discard/get_download; views v_forms, v_inspections, v_review_queue, v_inspection_reviews, v_inspection_history, v_findings, v_schedules, v_occurrences. Read-only SQL on TEST. A missing one: stop, that route will be 502.
2. Re-check the RPC signatures against test/fixtures-rpc-signatures-pending.json (schedule_* and inspection_reopen marked pending; evidence unverified). Update the fixture from the live catalog first; a mismatch is a Backend change, not a TEST problem.
3. `DRY_RUN=1 node scripts/post-apply-live-check.mjs` lists the 47 read-only checks. Then run it for real (CONFIRM_TARGET=ekwimtbmfouiobjwpuev, BASE_URL=local Backend, TOKEN of one user, TENANT_ID, optional SITE_ID, FORM_ID, INSPECTION_ID). It sends no sync op and creates nothing.

## 1. Health and identity
| Call | Expect | A different answer means |
|---|---|---|
| GET /health (no token) | 200 {status:'ok', service, version, uptimeSeconds, timestamp} | Backend not up or wrong port |
| GET /v1/me/capabilities?tenantId, no token | 401, body has message bearer_token_required, no code | guard missing on the route (security failure) |
| same with a bad token | 401 invalid_or_expired_token | |
| same with a good token | 200 | 503 identity_provider_*: the Auth URL or anon key in the env is wrong; 401 on a good token: wrong project |
| any response | Cache-Control: no-store, no x-powered-by | hardening not applied |

## 2. Reads (employee token with the three keys, then a manager token)
| Call | Expect | A different answer means |
|---|---|---|
| GET /v1/forms?tenantId | 200 array, at most 200 rows | 502: v_forms missing |
| GET /v1/forms?tenantId&limit=201 | 400 | validation off |
| GET /v1/inspections?tenantId&limit=5 | 200 array, no `answers` field in rows | answers in a list = leak, stop |
| same with mine=true (employee) | 200, every row has inspectorId = that user | other users' rows: the filter or the view column is wrong |
| same without mine (employee) | all inspections at the site (role-audit.md gap 1), expected | |
| GET /v1/inspections/review-queue?tenantId (DB 070) | 200 array with queue columns (waitingHours, assignedToMe) | 502: 070 not applied |
| GET /v1/inspections/:id | 200 with answers for a visible row; 404 inspection_not_found for a random id | 404 for a visible row: RLS or view wrong |
| .../reviews, .../history, .../findings | 200 arrays; findings is [] for an employee without findings keys (role-audit.md gap 4) | |
| GET /v1/schedules, /v1/occurrences (DB 069) | 200 arrays (empty at first) | 502: 069 not applied |

## 3. Start, answer, finding, submit (QA fixtures; creates rows on TEST)
All through POST /v1/inspections/sync, HTTP 200 every time: read results[].status and reason, never only the HTTP code.
| Step | Expect in results[0] | A different answer means |
|---|---|---|
| start (three-key employee, published template; templateId, siteId, title inside `payload` OR on the op) | applied; check the DB row got templateId, siteId and title either way. Sync drops keys the DB does not read (allow-list per op type): if a value is missing in the DB row, the allow-list is wrong, report it | rejected template_version_retired_or_missing: a key is missing (needs forms.read tenant, inspections.read and create at the site) or the template is not published |
| same op again (same clientOpId and payload) | duplicate | applied twice = idempotency broken, stop |
| same clientOpId, different payload | rejected payload_mismatch, stored row unchanged | applied = overwrite, stop |
| answers op (with expectedRevision) | applied | rejected revision_conflict: stale revision; validation_failed: details lists codes |
| findings op (DB 067) | applied | rejected with a reason: read it, an inspector without findings.manage can still create and edit own open findings per DE, but cannot read them back |
| submit op | applied, then GET /v1/inspections/:id shows status submitted | rejected inspection_already_submitted: it was submitted before |
| op after submit by the inspector | rejected inspection_already_submitted or inspection_returned | applied = a submitted inspection is editable, stop |
| 101 ops | 400 (DTO limit is 100) | |
| a body over 900,000 bytes (under 1 MB) | 413 payload_too_large from the Backend before any DB call | the DB's own 413 name payload_too_large would also map to 413 |
| A start by a user who lost site access / was reassigned | rejected site_access_lost / assignment_revoked | |

## 4. Review (reviewer token, then the inspector)
| Call | Expect | A different answer means |
|---|---|---|
| POST /:id/review {expectedRevision, decision:'return', reason, flaggedQuestionIds} | 200 | 422 flag_unknown_question or flags_only_on_return: body wrong; 409 inspection_not_reviewable: wrong status |
| same by the inspector who submitted | 403 self_review_not_allowed | 200 = self review allowed, stop |
| stale expectedRevision | 409 inspection_revision_conflict | 200 = lost-update protection broken |
| POST /:id/resubmit with no change (DB 076 draft; the reply is an optional note) | 422 resubmit_no_real_change | 200 = hybrid return rule not enforced |
| resubmit with a reply | 200 | 409 inspection_not_returned: not in returned |
| POST /:id/review decision:'approve' (reviewer) | 200, status approved | |
| reassign by a manager | 200 {inspectionId, inspectorMembershipId, revision} | 404 for a manager: view or role problem |
| reassign by the employee | 404 inspection_not_found (not 403) | 200 = employee can reassign, stop |
| reassign own inspection | 403 cannot_reassign_own_inspection | |
| reassign an approved inspection (send the CURRENT expectedRevision, read it from GET /:id first) | 409 inspection_approved_immutable | 409 inspection_revision_conflict instead = the revision was stale, the check did not test immutability |
| POST /:id/reopen | 501 reopen_not_available (no DB call) | any other = code changed |

## 5. Schedules (manager token; QA fixtures)
| Call | Expect | A different answer means |
|---|---|---|
| POST /v1/schedules {tenantId, siteId, templateId, title, frequency, startDate, timezone, dueAfterDays, inspectorMembershipId} | 201 {scheduleId, revision, version, generated} | 422 template_not_published / inspector_no_site_access / reviewer_same_as_inspector: the fixture or body, see the error table |
| same by the employee | 403 forbidden | 201 = employee can create schedules, stop |
| (read-only SQL, optional) has_function_privilege('authenticated','api.schedule_generate_run(uuid)','execute') | false (service_role only; the Backend never calls it) | true = the grant is wrong, report |
| after create, audit rows | hse.schedule.create by the user; generated and generate_skipped rows have no actor (job) | |
| GET /v1/occurrences?scheduleId | 200, rows generated, dueDate ascending | empty with generated > 0: view or RLS |
| POST /schedules/:id/reassign own schedule | 403 cannot_reassign_own_schedule | |
| POST /schedules/:id/cancel with the current expectedRevision | 200, then a second cancel 409 schedule_already_cancelled | |
| cancel with a stale expectedRevision | 409 schedule_revision_conflict | |
| cancel/reassign/upgrade by the employee | 404 schedule_not_found | 200 = stop |
| POST /schedules/:id/upgrade when already on the latest version | 409 schedule_version_unchanged | |

## 6. Evidence (only if the 068 signatures were verified in step 0; otherwise skip and say so)
| Call | Expect | A different answer means |
|---|---|---|
| POST /v1/evidence/intents (jpeg, 1000 bytes, sha256) | 200 with an upload target | 502: signature or name unmapped, stop and send DE the name |
| same clientEvidenceId, different file | 409 payload_mismatch (or evidence_request_id_reused) | |
| intent for a missing inspection | 404 evidence_target_missing | |
| intent over the single-file limit (10 MB photo, 25 MB file) | 422 `file_too_large` from the Backend's own pre-check, before any DB call | pre-check bypassed |
| intent the DB itself refuses as one file too large | 413 evidence_photo_too_large / evidence_file_too_large (from the DB, after the pre-check passed) | only reachable if the DB limit is lower than the pre-check |
| intent that would exceed the per-inspection count or total (100 MB) | 422 evidence_inspection_full / evidence_inspection_bytes_exceeded (DB aggregate checks; 422, not 413) | 413 here = the mapping changed |
| confirm before the file is uploaded | 409 evidence_object_missing | |
| confirm with a wrong sha256 | 422 evidence_hash_mismatch | |
| download while scan is pending | 409 `evidence_not_available` with `scanStatus` (the Backend's own gate; same code and status as the DB's) | 200 before a clean scan = scan gate broken, stop |
| download when the signed link cannot be made | 403 forbidden | |
| download an infected file | 409 evidence_not_available (scanStatus infected) or 422 evidence_infected from the DB | 200 = stop |
| discard | 204 | |

## 7. After the run
Write down every status you saw against this table. Anything different goes to the parent with the route, status, code and (for 502) the DB name from the DB log, never the token. Close the local Backend. Nothing from this run is a deploy or a production claim.

| (needs DB 072 on TEST, Reviewer-YES draft, NOT approved) sync `answers`/`submit` on a RETURNED inspection | applied (067 alone: refused inspection_returned; that result means 072 is missing) | |
| (072) sync `submit` with payload.reply of 10 or more characters on a returned inspection with no changed answer | applied; the reply is stored with the resubmitted review row | rejected resubmit_no_real_change = stop and report |
| (072) same with a reply shorter than 10 characters (or none) | (DB 076 draft) a reply is only an optional note: with no changed answer it is rejected with reason `resubmit_no_real_change` (the DB puts the error name in `reason`) in the per-op result, HTTP 200 | applied = rule broken, stop |
| sync `submit` with reply not text, or over 2000 characters | 400 reply_invalid before any DB call (Backend rule) | |

**DB 073 (draft, NOT approved, not on TEST).** When the sync log cap (5000 rows per user, tenant and hour by default) is reached, the DB fails the whole sync call (SY001 sync_log_cap_reached). The Backend answers 429 `sync_log_cap_reached` with `Retry-After: 60`, nothing else is stored for that call. Expected only with 073 applied; the app waits and resends the same batch. An unknown DB error from sync stays 502 `database_error` (the app backs off, see the sync queue table). Not testable on TEST without writing thousands of log rows: do not try.
