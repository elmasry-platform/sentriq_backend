# What the Backend tests prove, and what they do not

Head df34d0b (code as of b2900bb). Plain version: the Backend behaves as designed when the database answers the way DE's files say. Nobody has seen it talk to the real database yet.

## What ran (on a laptop, no network to TEST, run by the Backend)
- Jest: 32 suites, 462 passed, 5 skipped, 0 failed. 4 skipped are routes whose DB function is not on TEST yet (reopen, three evidence functions); 1 needs DE's real migration files and runs only when a folder with them is given (DE_FILES_DIR).
- HTTP-level tests: full pipeline 103, DB error map 62, list routes 81, role audit 14, plus smaller ones. They run the real app (token check, rate limit, validation, controllers, services, the database client). ONLY the network is faked: the Supabase auth and database calls return the JSON shape PostgREST uses.
- A name test compares every error name raised in DE's 058 to 071 files with how the Backend treats it (97 names).

## Proven in tests (given the assumptions below)
- Every route except /health needs a valid token (401, no database call). The caller's own token is the only credential sent on; no service-role key exists in the code.
- No caller can name another user in the body or query. Unknown body or query fields are 400 on routes with a DTO; routes without a query DTO ignore unknown query parameters. Unknown keys inside a sync op are dropped before sending, per op type.
- Sizes: sync up to 900,000 bytes, other routes up to 100 KB, then 413 before any database call.
- Each DB error name becomes the documented HTTP status and body code. An unknown name or unknown SQLSTATE is 502 database_error with no database text. A lock timeout is retried once, then 503 with Retry-After 1. Conflicts (40001, P0409) are never retried.
- Sync: a bad uuid, a duplicate clientOpId in one batch, a bad reply or a bad payload siteId/templateId refuses the WHOLE batch with 400 (invalid_uuid, duplicate_client_op_id, reply_invalid) before any database call. The DB log cap (073 draft) is 429 sync_log_cap_reached with Retry-After 60. Results come back one per op in request order, matched on the id in any letter case; a missing result is "rejected", never "applied".
- The queue doc (api-contract-forms.md, "Sync queue") says what the app does after each answer, and which answers must get a new clientOpId.
- Real bugs found by the full-pipeline tests and fixed: payload fields lost over HTTP; upper-case clientOpId not matched to the DB answer.

## NOT proven
- Nothing ran against real PostgREST, Postgres, RLS, Supabase Auth or Storage, Vercel, a browser or CORS from a real page. Statuses, SQLSTATE codes, message text and the error for a missing function are assumptions from DE's files and PostgREST's documented shape.
- DE migrations 060 to 073 are NOT on TEST (073 is a draft). Routes for 062, 068 (evidence), 069 (schedules), 070 (queue) and reopen are spec only until their functions exist and signatures are read on TEST. Role results are simulated answers, not real RLS.
- `auth.uid()` behaviour under a forwarded user token: the definition was read on TEST (reads request.jwt.claim.sub, then request.jwt.claims->>'sub'; md5 ea3b41bf29e2ad573067939329aa088e), and real-session route proofs ran with forwarded user tokens. Not proven here: behaviour on any other project.
- The 413 limits use the Backend's own byte count; Vercel's limit is higher and was checked only from public docs.
- Rate limits count per server instance, not globally. The auth cache is off by default.
- Throughput, cold starts, large lists, storage upload and scan flow, token expiry details, and the live-check script against a real target have not been tried.
- Which DB answers are stored and replayed (the queue table) comes from reading SQL, not from a run.
- Review results are relayed to the Backend by the coordinator; this file is not itself evidence of any approval. They concern diffs, not a running system. Nothing is deployed, applied or merged.

## Open
- The sync key list per op type is a second copy of the DB contract (start: siteId, templateId, title; answers: expectedRevision, answers items {questionId, value}; findings: expectedRevision, findings items, removeFindingIds, confirmHiddenQuestionIds; submit: expectedRevision, confirmHiddenQuestionIds, reply; attach_evidence: envelope only). Re-grep it whenever DE changes 061, 062, 064, 067, 072 or 073. If it is wrong the Backend silently drops a key the DB reads; the first TEST sync rows show it.
- Sync on returned inspections and `reply` on submit need DB 072 (draft, not on TEST). Returned inspections are resubmitted through POST /v1/inspections/:id/resubmit.

## What would change the picture
The first TEST run (docs/first-test-run.md): each row turns an assumption above into an observed answer, or shows which one was wrong.
