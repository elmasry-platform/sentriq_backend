# Backend handover (2026-12-03)

This is the backend half of the project handover. It is written so a different
team can continue without the previous team. It covers: repo and branch, every
commit on the branch and what it changes, the state of work items 1, 2 and 3,
which migrations each item needs and where they exist, what is live on staging,
the owner's standing limits, and how to deploy the backend to staging.

## 1. Repo and branch

- Repo: `github.com/elmasry-platform/sentriq_backend` (public).
- Branch: `handover/backend-2026-12-03`.
- The branch tip is `8b34cd9` plus three handover commits (`ae6f673`, `a4225b9`,
  and the commit adding this file).
- The same 185 commits ahead of `origin/main` are also on
  `origin/staging/current-backend`, the deploy source for the staging backend.
  Nothing here is merged to `main`.
- Stack: NestJS + TypeScript, deployed to Vercel for staging. The only
  Vercel-specific files are `api/index.ts` (serverless adapter) and
  `vercel.json`; all configuration is environment variables.
- Trust model: the UI calls the backend with the user's Bearer JWT; the backend
  forwards that JWT to PostgREST so row-level security and the `api.*`
  function guards decide access. The backend never holds a service-role key.

## 2. Work items, exact state

### Item 1 - staging UI ref (frontend repo, parked)

- Goal: create ref `staging/current-ui` in `sentriq_ui` at commit
  `19cf681a966b6ad174ba7334e9f73144f6f4a4ee`.
- State: PARKED. No ref was created. The push waits on a vault completion
  notice for the token "GitHub push token sentriq_ui"; the notice never
  arrived. Conditions once the token lands: verify it is fine-grained, scoped
  to `sentriq_ui` only, Contents:write only, no Administration or Actions
  permissions; then create exactly that one ref; anything wider, stop.

### Item 2 - inspection draft assignment visibility (COMPLETE, unapplied)

- File: `handover/migrations/202612030001_inspection_draft_assignment_visibility.sql`
  (sha256 `53483746938c7f4eef6df9fd107a9e84722b1570fccd165f81e5e44f4f0c9f79`).
- What it does: closes draft inspection content visibility through task
  assignments (guard change to `private.guard_inspection_update`).
- Verification: replayed and tested in a local scratch replica of all 112 TEST
  migrations with fixtures; artifact checks passed.
- TEST state: NOT applied. A read-only count was run on TEST:
  drafts_total 1023, drafts with null owner 0, drafts whose owner membership
  is inactive 0.
- Known remainder (owner's own words): the migration closes draft content, not
  draft metadata. `private.assigned_inspection_ids` (migration 0100) still lets
  a caller with an active task assignment learn a draft's id and updated_at.
  Severity S4, needs a separate approval to change 0100.
- Needs before apply: the owner's apply approval. It has not been given.

### Item 3 - permission profile read module split (COMPLETE, unapplied)

- File: `handover/migrations/202612030002_permission_profile_read_module_split.sql`
  (sha256 `927147d4e32651d81dbc91c1875c02068627cb8d5bd2ec9c2f29811465bffdf2`).
- What it does: splits profile read access so a profile carrying any module no
  longer exposes the rest.
- Verification: same scratch replica; artifact checks passed.
- TEST state: NOT applied.
- Impact count: COULD NOT BE MEASURED on TEST. The management read-only
  endpoint's role cannot execute `private.has_module_entitlement` (42501), and
  the rewritten count without that function returned all zeros, which was
  reported as "possibly no read access", not as proof of zero. A genuine zero
  is possible but unproven. In the scratch fixture the same statement counted
  2|2|1|3|6|2 across its six measures.
- Needs before apply: the owner's apply approval. It has not been given.

## 3. Migrations: what each item needs and where it exists

- The database migrations themselves live in the separate `sentriq` database
  repo (112 versions on TEST, latest `202611250043`). This backend repo holds
  no migration history; the two files under `handover/migrations/` are
  handover copies only, so deploy tooling in this repo cannot pick them up.
- Item 2 needs `202612030001_inspection_draft_assignment_visibility.sql`:
  exists as a file and in the scratch replica only; NOT on TEST.
- Item 3 needs `202612030002_permission_profile_read_module_split.sql`:
  exists as a file and in the scratch replica only; NOT on TEST.
- Applying either is a TEST migration, which the owner's standing limits
  forbid without his explicit approval.
- Backend prerequisite on any Supabase project: expose the `api` schema
  through PostgREST (Settings, API, exposed schemas), matching
  `supabase/config.toml` in the database repo (`api`, `core`, `iam`, `hse`,
  `audit`; `private` stays unexposed). Until then `/v1/*` returns
  `502 database_error:PGRST106`.
- TEST project ref: `ekwimtbmfouiobjwpuev`. The staging UI
  (`sentriq-staging-ui.pages.dev`) and `sentriq-landing.pages.dev` both talk to
  it, so "staging" data is TEST data.

## 4. What is live on staging and what is not

- Staging backend: Vercel project `sentriq-backend-staging`
  (`sentriq-backend-staging.vercel.app`), built from
  `origin/staging/current-backend`, which contains this branch's tip. All
  endpoint work listed in the appendix is on the staging deploy source.
- Not on `main` (and therefore not on any production deploy): all 185 commits
  in the appendix. Headlines: forms templates API and validate; inspections
  read routes, keyset cursor paging, `mine` filter; review queue; review
  decide/resubmit/reopen; the idempotent offline sync endpoint with its title
  guard and error mapping; evidence intent/confirm/scan-gated download;
  schedules and occurrences; `/v1/authorize` and capabilities.
- Worker (`worker/`): one-shot evidence worker, draft with mocked tests only;
  never deployed, no worker login exists.
- The real-DB route test plan under `docs/` is a plan only; it was never run
  against TEST.

## 5. Owner's standing limits (in force at handover)

Quoted from the owner via the coordinating agent, 2026-12-03 16:33:

- no merge to main
- no lumina change
- no Production deploy
- no migrations on TEST or Production
- no unapproved RLS, IAM or grant changes
- PR #26 stays parked
- no authenticated API login today (lifted once, by him, for one password
  change on 2026-12-03)

No deletes of data or audit rows. No service_role anywhere. Secrets never pass
through chat; passwords and tokens live only in the vault.

## 6. Deploy the backend to staging

Prerequisites: access to the Vercel project `sentriq-backend-staging` and the
values for the variables below (the previous team kept values only in the
deployment's own settings and the vault; never in the repo).

```bash
npm ci
npm run build
npx vercel link --project sentriq-backend-staging
npx vercel deploy --prod        # or push to the branch the project builds
```

Environment variable NAMES (values must come from the new team's own
secrets store):

- `SUPABASE_URL` - `https://<ref>.supabase.co` of the target project.
- `SUPABASE_ANON_KEY` - the public anon/publishable key. The service-role key
  must NEVER be configured here.
- `CORS_ALLOWED_ORIGINS` - exact origins only; required and fail-closed when
  `APP_ENV=staging`.
- `APP_ENV` - `staging` on staging.
- `AUTH_CACHE_TTL_SECONDS` - optional, auth cache off by default.
- `PORT` - local development only, unused on Vercel.

Worker variables (draft worker only, not deployed): `WORKER_DATABASE_URL`,
`WORKER_SUPABASE_URL`, `WORKER_STORAGE_TOKEN`, `WORKER_STATE_PATH`,
`WORKER_LOCK_PATH`.

## 7. Not done at handover

- No merge to `main`; no production deploy; nothing applied to TEST.
- Item 1 parked (section 2). Items 2 and 3 await the owner's apply approval.
- Item 3's impact count is unmeasured (section 2).
- Item 2's S4 metadata remainder (`private.assigned_inspection_ids`, migration
  0100) is unchanged.
- Evidence scanner owner undecided (see `docs/`); evidence header signature
  check sits behind an OFF flag.

## Appendix: every commit ahead of origin/main and what it changes

Handover commits on this branch:

```
a4225b9 Handover: item 3 - permission profile read module split migration (scratch-verified, not applied to TEST)
ae6f673 Handover: item 2 - inspection draft assignment visibility migration (scratch-verified, not applied to TEST)
```

The 185 commits, newest first (each message describes its change):

```
8b34cd9 Tests: emoji length matrix symmetric over HTTP (150/151/200/300 pass, 301 refused, conflict and null cases)
b502901 Sync start op: an explicit null title at one location with a value at the other is refused (400 title_invalid, reason mismatch), in both directions - neither value is silently ignored; null alone or at both locations keeps the template-title fallback
0a8ce08 Pin the any-op non-string title refusal for non-start ops
54c643d DTO title v4: non-string guard at toDbOp + payload parity cases
d6268df Sync start op: one title rule for the top-level field and payload.title - trim edge whitespace only (bidi marks, ZWJ/ZWNJ and other format characters are kept), require at least one visible character, measure in Unicode code points like PostgreSQL char_length (1..300); when both locations carry a value they must agree after normalization or the op is refused; absent and null keep the template fallback; the DB receives the normalized title; the error code is always title_invalid
f9cdd2c Sync start op: a present title with no visible character is refused (reason blank), absent and null keep the template fallback
c50d0e9 Tests: top-level title is measured raw by the DTO, the same string in payload passes DTO and toDbOp (trimmed by the flatten check)
28b3f25 Sync start op: Title Guard after flatten, same rules as the DB guard v3
5765fde Tests: null or empty cursor sort key rejected before any DB call; docs: a cursor page is two reads
2526e21 List cursor: send the keyset as two plain range queries instead of one OR predicate (same rows and order); mocked equivalence tests
51772ee Docs: list paging, mine and review-task contract; review-queue view present on TEST
516b6ee Keyset walk tests: ties, filters per page, tampered cursors, no membership, replay across tenant and filters (mocked only)
25d9210 Inspections list: mine filters by the caller's own membership id (indexed column) instead of the joined inspectorId; same rows, mocked tests only
d7f0fb3 Keyset paging: tests for status, mine, assignedToMe with cursor, URL encoding of +, cursor-with-filters note
26c3cd5 Keyset cursor paging on GET /v1/inspections and /v1/inspections/review-queue
3ff815c docs: repair sentences and brackets damaged by the wording pass
7493bc3 docs: neutral wording for review and approval references (docs, worker README, fixture source fields)
1ad804e can_list_inspections: single attempt, no lock-timeout retry (keeps list/queue worst case at 8.5 s) (mocked tests)
2d79eed GET /v1/inspections and review-queue: ask api.can_list_inspections first, false is an empty list (mocked tests)
7b72e4e validate: a non-array DB answer is 502 database_error, never valid:true
659b1f8 POST /v1/forms/validate answers { valid, errors } (valid = empty list); contract doc and spec (mocked only)
3691e32 Test: /v1/authorize answers 504 database_timeout on a DB call timeout (mocked only)
c7c4412 Map a DB call timeout to 504 database_timeout on read, schedule, review, evidence, sync and capabilities routes (mocked tests)
f88f918 Docs refresh: auth.uid() read, 068/072/073 applied on TEST, plan headers historical
4dec11f Neutral wording in forms API contract (return rule)
f0b9dd3 Neutral wording in real-db route test plan (step order heading)
e8fde2c Neutral wording in real-db route test plan
0f0480c Neutral wording for remaining attribution comments
7c4135a Remove attribution from review DTO comment
4013061 fix: rpc empty body (void function 204/200) is null; non-JSON body is a 502 PostgrestError; mocked tests
f1e5196 test: rpc retry predicate (timeout and conflicts not retried, 55P03 once), mocked only
44843fd docs: step 085 applied on TEST, no Worker login exists (local)
ec0841c docs: service_role path closed on TEST after step 084 (local)
7ff491a forms: map form_locked_try_again (DB 064) to 503 busy_retry by name; list, table test, docs
020bed8 backend: comment order
da2157d backend: DB attempt 3 s, sync batch note, test title
1f2be5d backend: per-request time budget, timeout = 504 outcomeUnknown, clean 400 for capabilities tenantId
95aac47 backend: 8 s timeout on PostgREST/auth/storage calls
bd5efca cors: fail closed when APP_ENV=staging has no usable list
6e8fc16 cors: exact origins only (CORS_ALLOWED_ORIGINS list; production constant = apex)
07f1577 worker: fixes (refusal alerts, etag check, pg pinned worker-only, TLS-in-URL refused)
a8a4726 docs: scan-before-confirm, status function, 100 MB scope (084/085 drafts)
205a2e0 draft: one-shot evidence Worker (mocked tests only)
aa5660f docs: file_too_large row carries EN/AR text
b1e2b2c docs: route doc revision (same limit two names, scan-state gap and proposal, 429 note, ids, EN/AR file)
a213aee docs: route-test expectations per route (plan only, nothing run)
cb069d5 test: null DB limits are not turned into the policy defaults at service level
62fa887 evidence: HEIC closed (jpg/jpeg/png/pdf only), signature check without HEIC, maxFilesPerSubmission 20, docs as status facts
7092eeb evidence content check: point wording at DE draft 083
400a3bb evidence content check: confirmed retry passes through, empty object is 422, docs (header check only)
f42259c test: jpeg third byte
874a5fb feat(evidence): header signature check + confirm pre-check behind OFF flag (mocked only)
09dc2c5 evidence: image/heif refused outright (name or declared mime is not content proof); docs
fcfd652 evidence totals: null DB limit means no limit; only a missing value uses policy constants (file count stays undefined)
0ec2828 evidence usage consumer: null limits mean no limit (target without inspection), p_supersedes 4th argument restored
f6bed57 evidence usage consumer: 3-argument user-token RPC, inspectionId accepted, supersedes skips the early check
a81470d evidence: extension and mime checks (heif for .heic only, normalised), per-inspection totals from a draft usage RPC (flag off), docs; declared data only, bytes not verified
9728c19 real-DB plan rows 38 and 42: check response body has details
2756270 076 details: question and evidence ids (ids only) from the DB DETAIL on resubmit 422; sync passthrough test; docs
8669be1 docs: route-plan rows 41, 41b, 42 corrected
b96670c docs: resubmit route line names the routing rule
134a3d8 docs: real-change resubmit rule, 076 route-plan rows, first-test-run rows merged
dd8a83d docs: line 98 states the owner's resubmit rule
a9bd8bf resubmit: both SY001 and 22023 mapped by message (tests); evidence_ref_duplicate autosave note; reply_required_when_unchanged removed from UI-facing docs
16d70c2 docs: evidence_ref_invalid on autosave, client must show the question and allow removal
3c1df22 errors: resubmit_no_real_change (076), review_not_independent (079), inspection_review_not_permitted table row; names, tests, EN/AR docs
c0b6092 docs: owner decision references and status wording
f84e044 errors: evidence_ref_invalid, evidence_ref_duplicate (DB 076 draft) on resubmit (422) and sync reason; names, tests, EN/AR docs
041086d docs: approval-claim wording removed (status facts only)
1ace12e sync test: array value (evidence ids) in answers passes unchanged
52b1f9e docs: evidence status line states facts only (no approval claim)
3d0e675 evidence intent: clientEvidenceId required; retry and reused-id tests; scan gate wording
99ff7b8 evidence intent and confirm aligned to DB 068 migration text; DTOs, tests, fixture, docs
8fd6b8e evidence download: scan gate kept as second layer when the DB return carries a scan field
3ade374 evidence download aligned to DB 068 (p_tenant_id, p_evidence_id, storageKey; tenantId query); no scan gate; tests, docs
6a67a7e sync: no_independent_reviewer reason (DB 075 draft) passes through; test; doc
6f2fb22 errors: no_independent_reviewer (DB 075 draft) -> 409; names list, table test, EN/AR doc (AR machine draft)
daa93a0 docs: template History read via api.v_audit_events (UI/DE read)
28471e5 docs: test plan row uses published for un-retire
c5039ed docs: un-retire assignments line cites 077 test U14
ddafd8f forms: un-retire target is published (DB 077 draft); unretire error names; tests, docs
9efcc92 docs: empty string number behaviour change listed
1b97fb3 docs: exact digit behaviour
efc71f1 edge normaliser: Arabic-Indic and Persian digits in number/date fields; payload_mismatch forwarding test; docs
892f45f docs: client text for blocking row is UI-owned; old text only for cancelled case
84535a9 docs: retry column wording for blocking row
73b0c6c comments/docs: blocking rule is a recommendation, manual resend rule
ab2d136 sync: every rejected validation_failed is blocking; 074 names (schedule_frequency_not_allowed, inspection_cancelled), cancelledDrafts; tests, docs
c629b33 runner rev 4: crypto hash, JWT file check, plan notes
85cb886 runner: localhost only, exact RUN_APPROVED, migration files, expectation sources; plan rev 3
2cf647e docs+script: real-DB route plan rev 2, dry-only runner skeleton
8c83797 docs: real-DB route test plan (plan only)
edde339 docs: soften Retire/Archive claims
dee2368 api: reword comments, no approval attributions
eb67472 api: no new yearly schedules, Retire replaces Archive (archived refused); tests, docs
f43edcd test: two DB 073 draft names on the list (sync_log_cap_reached mapped, sync_log_row_invalid intentionally 502)
03ef6b5 docs: drop approval label from 072 line
ad3a5e2 docs: proven-not-proven skipped-test wording; no approval claims in the file
5adcef6 docs: refresh proven-not-proven for df34d0b
b303a2e docs: queue table fixes (op_malformed not stored, 409 whole-call rare)
94c6dec sync: 429 sync_log_cap_reached (DB 073 draft) with Retry-After 60; unknown SQLSTATE stays 502; tests, docs
61c1b21 sync: invalid_uuid for payload.siteId/templateId on start; queue handling table (every answer and code); tests
7434434 test: pipeline case test uses a letter uuid so it fails without the fix
2ce37e9 sync: match DB results case-insensitively on clientOpId, return the client's spelling; tests
3f6c067 sync: duplicate clientOpId in one batch is 400 duplicate_client_op_id; tests; docs and UI error row
e75cb7c sync: positional safety net for DB results without clientOpId; docs on op_malformed and position matching; bad inspectionId test
1e5c1fd sync: reply_required_when_unchanged known reason + test; checklist reject shape corrected after reading 072/062/067
098f9b8 sync submit: reply must be text <= 2000 (400 reply_invalid); checklist rows for 067+072 cases
c83276d docs: open DB decision on sync reply and returned inspections
57e0cf1 sync allow-list: submit keeps reply; tests; doc note
ab8069d sync: allow-list payload keys per op type (and answer/finding item keys); tests incl. retry stability
c35806c docs: fix stale evidence status line
273a069 evidence download gate 409 (one code one status); unknown query params documented; proven-not-proven wording; payload allow-list listed open
7bc11f6 docs: checked against 069 v7 patch; generate_run noted as not used
2e5c4b0 fix: payload fields lost over HTTP in toDbOp; gap tests (evidence, sync, 401, params); proven/not-proven page; first-run and script notes for 069 v7
f2156e0 fix comment placement in full-pipeline case table
6eb75bc full-pipeline tests: DE-shaped errors, defensive 40001 label, form lock case, not-proven notes
6da3bac full-pipeline HTTP tests: real AppModule, hardening, CORS, throttle; only fetch mocked
7832dd1 docs: target host check, approvals, evidence size rows, Vercel limit finding
6bdaec8 docs: first TEST run checklist; live-check DRY_RUN mode and mine check
0484c7d UI error table: 401 row fixed, identity 503 rows, header renamed
b41b1b8 GET /v1/forms: limit/offset like the other lists; tests; paging doc
eb2ca47 list route paging/filter HTTP tests; UI error table EN/AR draft; doc coverage test
3b0cae6 name list checked against real 058-071 files; computed names; evidence guards
878ef76 name list: 12 names from; form_status_unchanged 409
dd0d6d8 map 068 evidence errors, form_approve/retire_not_permitted, 40001 in sync; coverage test with fixed name list; HTTP table rows
a86dc0e HTTP tests: DB error names to statuses (mocked)
bbfd8fb docs: mine is not an access control
697a689 fix tests for mine filter
921fca0 inspections list: mine filter; UI-must-know section
cae89a6 role audit: HTTP tests (mocked) and docs/role-audit.md
7b81911 cache returns copies; deploy note on trust proxy
28290b2 per-session throttle bucket, optional auth cache (off by default), tests, docs
0024690 HTTP-level cases for reviewer_same_as_inspector and evidence_target_missing
b335885 map evidence_target_missing (404) and reviewer_same_as_inspector (422)
3c94c68 schedules: real-date check, reason length doc
b8876d8 schedules routes against DB 069 v3 (list, create, cancel, reassign, upgrade, occurrences), 070 types check, docs
bbb0b7d docs: who can start/sync, inspector cannot read findings back
9229c3d live check: no sync op, CONFIRM_TARGET gate, status+code only; reopen answers 501; sync logs code only; int-bounds HTTP spec
f40dd6e bounded int pipe, bootstrap retry after failure, localhost CORS only outside production
37dc544 post-apply live check script (TEST, writes nothing)
10639e9 security self-review fixes: CORS PUT, no-store, schedules status pipe, route guard test
5b9664a docs wording
b42f3cd 071 hint passthrough on self-approval 403, wording fixes
de25bc5 review queue route (DB 070 draft, local), flaggedQuestionIds/photoRefs types, docs
f92fa81 read routes: HTTP-level specs (bounds, bad uuid, allowlist, empty list), docs notes, plan copy
5d47052 docs: 068 plan v3 (head 6b6b56f)
197b105 inspections: read routes (list, detail, reviews, history, findings), reassign, evidence discard, specs; types file corrections and read types; contract doc
cddcdef docs: ui-contract-types.ts (verified routes only) and index entry
cbd3dd0 docs: index and cross-links, copies of the draft apply plans
2d54be7 docs: evidence signatures final for 068 (review done), scanner owner undecided
1ea74bd docs: evidence quota rules, replay status check, inspection_id quota caveat, scanner owner options (not decided)
1534369 evidence: Backend type check aligned to DB 068 allowlist (no webp, heic added) + spec
d369103 docs: evidence spec for the 068 amend (3-arg confirm, report_scan with hash and mime, 24 h TTL, cleanup, allowlist); not final
2de4ad0 hardening: 1 MB JSON limit only on the sync route, 100 KB elsewhere (bodyParser off, route-level parsers) + spec
50fe151 sync: 413 payload_too_large (DB message and 900 KB pre-check), 1 MB JSON body limit, docs on limits
865fcd3 sync: error mapping specs (P0409, 55P03, 22023) and revision chain spec; docs: evidence amends (scan_sha256, pending expiry, client request id)
e445513 docs: evidence spec, trust gap, uploads refused by design, unmeasured hash time
965bfb2 docs: evidence spec, retry id, byte read with uploader token, map on message
eaa77b1 docs: evidence routes spec after DB 068 (spec only)
fabf3c4 sync: findings op limited to 100 findings and 100 removals (DB limits)
1e988d7 sync: photoRefs labels must be 1 to 200 chars (DTO + spec)
c9f5045 docs: start result, revision chain, photoRefs working rule (DE)
937ef3f docs: sync start op and finding photoRefs mapping (from DE contract)
c3207ab docs: forms row says 064 is not on TEST (conflict still 40001 there)
269fe65 reviews: map inspection_not_returned, inspection_not_reassignable (409); docs list the 7 skipped specs
2f6b7da reviews: DB decision strings and error names, tenant mismatch 400, pending RPC signature specs from DE contract, docs status table
ab64f90 sync: flat DB op, p_ops only, read response.results, pass DB reasons; DTO findings shape and offset-only deviceNowAtSend; forms: reason on set_status, RPC signature spec
720cc30 sync DTO: findings op type and deviceNowAtSend (for DB 067), specs and contract doc
e18a37c api: 55P03 -> 503 busy_retry (1 retry), stale review P0409/inspection_review_stale -> 409 inspection_revision_conflict (reviews and sync)
5afb88d docs: ops note on idle_in_transaction_session_timeout
c0eb547 scripts: db contract check (sql, mjs) and cross-company isolation check
11cdfda db contract: add v_memberships (test caught the omission)
3d68317 db contract manifest, test and deploy-order rule
4f11e7b reviews: make decide async so the 422 is a rejection (fix failing test)
f081252 review 2nd round: flaggedQuestionIds, optional approve reason, spec-only policy note, contract notes
8b31f50 align with DE RPC names; review/resubmit/reopen endpoints (staging)
adc2512 review 82 fixes: server-computed changed answers, unchanged reply, reason min length, encoded storage path, contract decisions
49782c4 policy: hybrid return routing (Mohamed 27729263) with tests
a74312a feat: evidence (scan-gated 10-min signed download) and schedules/occurrences endpoints, mock-tested (staging)
d645475 docs: sync payload comparison by SHA-256 of canonical answers
02ccdb0 forms API: align with 058 fixup (tenant on validate, expected revision, versions, new errors)
58ec5c2 feat(policy): evidence limits, scan-gated download, return/hidden defaults as constants
1e55ba8 feat(inspections): idempotent offline sync endpoint, forms API contract (staging)
477978c feat(forms): templates API passthrough with error mapping (staging, no deploy)
```
