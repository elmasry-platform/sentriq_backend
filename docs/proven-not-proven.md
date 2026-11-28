# What the Backend tests prove, and what they do not

Written for Mohamed and the team. Plain version: the Backend code behaves as designed when the database answers the way DE's files say. Nobody has yet seen it talk to the real database.

## What ran (local, no network to TEST)
- Jest: 32 suites, 441 passed, 5 skipped, 0 failed (at the head named in the report that carries this file).
- HTTP-level tests (supertest, real Nest pipeline): full-pipeline 95, DB error map 62, list routes 81, role audit 14, plus 6 smaller. In the full-pipeline file the real AppModule runs (auth guard, identity service, throttler, PostgREST client, controllers, services), with the production body limits, security headers, CORS and strict validation. ONLY the network is faked: global fetch answers the Supabase auth endpoint and PostgREST with the JSON shape PostgREST uses.
- A name list test compares every error name raised in DE's real 058 to 071 files with how the Backend treats it (97 names, all listed).

## Proven in tests (given the assumptions below)
- Every route except /health is refused without a valid token (401, no DB call). The caller's own token is the only credential sent to the database; the anon key is the only key; no service-role key exists in the code.
- No caller can name another user in the body or query (unknown keys inside a sync op are dropped before sending, per op type): unknown body or query fields are 400 on routes with a DTO (routes with no query DTO ignore unknown query parameters), and `mine=true` uses the user id from the verified token.
- Bodies: sync up to 900,000 bytes, other routes up to 100 KB; above that 413, before any database call.
- Each DB error name in DE's files becomes the documented HTTP status and body code (table in the contract doc); an unknown name is 502 with no database text; a lock timeout is retried once then 503 with Retry-After; conflicts (P0409, 40001) are never retried.
- Paging bounds, filters, no-store and security headers, CORS for the portal origin only, rate limit per session and per IP (one instance).
- The sync result is never trusted blindly: a missing result is "rejected", never "applied".
- One real bug was found by the full-pipeline tests and fixed: an op field sent inside `payload` (for example expectedRevision, templateId, siteId, title) was dropped over real HTTP, because the validated object carries empty optional fields that overwrote the payload values. Plain unit tests had missed it.

## NOT proven
- Nothing ran against real PostgREST, Postgres, RLS, Supabase Auth, Supabase Storage, Vercel or a browser. Statuses, SQLSTATE codes, message and hint text, and the error for a missing function or wrong signature are assumptions from DE's files and PostgREST's documented shape.
- DE functions 060 to 071 are NOT on TEST. Routes for 062, 068 (evidence), 069 (schedules), 070 (queue) and reopen are spec only. Role results (employee, manager) are simulated DB answers, not real RLS.
- `auth.uid()` behaviour under a forwarded user token is assumed (a read-only check of its definition is requested from Mohamed, not approved, not run).
- The 413 limits use the Backend's own byte count. Vercel's own limit (4.5 MB) is higher and was checked only from public docs.
- Rate limits count per server instance in memory, not globally. The auth cache is off by default.
- Throughput, cold starts, large list responses, storage upload and scan flow, clock and token expiry details, and the live-check script against a real target have not been tried.
- Security review and Reviewer YES are on diffs, not on a deployed system. Nothing is deployed, applied or merged.

## What would change the picture
The first TEST run (docs/first-test-run.md): each row there turns an assumption above into an observed answer, or shows which one was wrong.

## Open
- The sync op payload is allow-listed per op type (start: siteId, templateId, title; answers: expectedRevision, answers items {questionId, value}; findings: expectedRevision, findings items, removeFindingIds, confirmHiddenQuestionIds; submit: expectedRevision, confirmHiddenQuestionIds, reply; attach_evidence: envelope only). The key list comes from DE reading 061/067 (not run on TEST, Reviewer has not checked it). The key list is a second copy of the DB contract: re-grep it whenever DE changes 061, 062, 064 or 067 (Reviewer confirmed it against those files, 250). If DE's list is wrong or goes stale, the Backend silently drops a key the DB reads. The first TEST run shows it: each sync row must show the values in the DB row.
- DB 072 (Reviewer-YES draft, not on TEST, not run by anyone yet) is said to make sync work on returned inspections and read `reply` on submit; until it is applied and the three checklist rows pass, do not rely on it. Backend side: `reply` must be text of at most 2000 characters (400 reply_invalid). History of the question (DE, not confirmed by a run): on the final stack (062 then 067), sync `submit` may not read `reply`, and sync may refuse a returned inspection (inspection_returned), because 067 replaced 062's sync_apply_op. The Backend must not rely on either. Returned inspections are resubmitted through POST /v1/inspections/:id/resubmit (api.inspection_resubmit(p_id, p_expected_revision, p_reply), which does take reply). The `reply` key stays in the sync allow-list but is untested against the DB.
