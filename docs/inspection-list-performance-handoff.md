# SENTRIQ — Inspection List Performance Engineering & Instinct Handoff Report

## Evidence Label Legend

- **VERIFIED**: Directly executed and confirmed against the actual K-baseline source tree in this local container environment.
- **NOT PROVEN**: Assumed from repository documentation or prior read-only reports, or not directly measurable against live TEST / PostgREST / PostgreSQL 17 from inside this container.
- **INCONCLUSIVE**: Available local evidence does not prove an alternative SQL query strategy is faster than the K-baseline split-predicate implementation in PostgreSQL.
- **BLOCKED**: Cannot be executed directly inside the AI Studio Node-only container due to missing `.git` / `git` CLI, missing PostgreSQL 17 binary, or missing external database migration/seed files.
- **NOT RUN**: GitHub Actions cloud runner execution and live PostgreSQL 17 SQL benchmarks were not executed from this isolated container.

---

## 1. Repository & Baseline Verification

| Item | Status | Detail |
|---|---|---|
| Baseline Source Identity | **VERIFIED (sandbox session, historical)** | During the sandbox session the workspace matched `elmasry-platform/sentriq_backend`, branch `feat/inspections-keyset-split-predicate`, commit `acc4387f8267550a5ab531112e8bbb6609c634ac` (93 initial files; baseline Jest: 45 suites, 617 passed, 5 skipped; E2E: 1 suite, 9/9 passed). On this integration branch the verified baseline is `8b34cd946b84cafa1a89f6320816dacd1e738a03` (`staging/current-backend`) plus commits `b38332b` and `4948209`. |
| Original SENTRIQ Repositories Untouched | **VERIFIED** | Zero connections, commits, pushes, or settings changes to `elmasry-platform/sentriq_backend`, `elmasry-platform/sentriq`, or `elmasry-platform/sentriq_ui`. |
| TEST / Production Isolation | **VERIFIED** | Zero network calls to external Supabase, TEST, or Production. Live scripts (`scripts/post-apply-live-check.mjs`, `scripts/real-db-routes.mjs`, `scripts/check-db-contract.mjs`) were not executed. |
| Out-of-Scope AI Studio Preview Files Reverted | **VERIFIED** | `src/main.ts` and `package.json` are restored to their exact baseline `acc4387f` contents; `.env.example` and `metadata.json` were deleted so no production startup behavior or package scripts are altered for AI Studio preview. |
| Git Commit & Push to `gemini/inspection-list-performance` | **BLOCKED** | `.git` is not mounted and `git` CLI is not installed inside `/app/applet`. No commit SHA is claimed. Complete changed files and a unified diff against `acc4387f` are provided for Instinct to apply to `gemini/inspection-list-performance`. |
| GitHub Actions Remote Run | **NOT RUN** | Workflow `.github/workflows/ci.yml` is authored and locally verified step-by-step, but remote GitHub Actions execution is `NOT RUN` until Instinct pushes the patch to the sandbox repository. |

---

## 2. Out-of-Scope AI Studio Changes Review & Reversion (`VERIFIED`)

| File | Disposition | Explanation |
|---|---|---|
| `src/main.ts` | **REVERTED TO BASELINE `acc4387f`** | Temporary AI Studio preview changes (fallback `SUPABASE_URL`/`SUPABASE_ANON_KEY`, `GET /` route, and `'0.0.0.0'` host argument) were completely removed so production startup fail-closed behavior (`validateEnv(process.env)`) and `app.listen(config.port)` remain 100% identical to baseline commit `acc4387f`. |
| `package.json` | **REVERTED TO BASELINE `acc4387f`** | Temporary `"dev"` script added for AI Studio preview was removed so `package.json` is byte-for-byte identical to baseline commit `acc4387f`. |
| `.env.example` | **DELETED (Reverted)** | Not present in baseline commit `acc4387f`; removed to keep the diff strictly focused on the engineering task. |
| `metadata.json` | **DELETED (Reverted)** | AI Studio platform metadata file, not part of the backend repository; removed. |

---

## 3. Original Implementation & Request Path Analysis (`VERIFIED`)

Inspection of `src/inspections/inspections.controller.ts`, `src/inspections/read.service.ts`, `src/inspections/read.dto.ts`, `src/common/keyset-cursor.ts`, `src/supabase/postgrest.service.ts`, and `src/identity/identity.service.ts` confirms the exact `GET /v1/inspections` execution path:

1. **Authentication Guard (`SupabaseAuthGuard` → `IdentityService.verifyAccessToken`)**:
   - Verifies the caller's Bearer token via `GET ${SUPABASE_URL}/auth/v1/user` with `AbortSignal.timeout(2500)` and the public anon key (`AUTH_CACHE_TTL_SECONDS` defaults to `0`).
2. **DTO Validation & Cursor Decoding (`ListInspectionsQuery`, `decodeCursor('list', q.cursor)`)**:
   - Validates `tenantId` (UUID), optional `siteId` (UUID), optional `status` allowlist (`draft`, `submitted`, `in_review`, `returned`, `approved`), optional `mine` (boolean), `limit` (`1..200`, default `50`), `offset` (`0..100000`), and `cursor` (`base64url` JSON `{ k: 'l', t: <ISO-timestamp>, i: <uuid> }`).
   - Rejects `cursor` combined with `offset` (`400 cursor_with_offset`), invalid/null-timestamp list cursors (`400 invalid_cursor`), and `mine=true` without `userId` (`401 unauthorized`) **before** any database call.
3. **Permission Gate (`InspectionReadService.canList` → `api.can_list_inspections`)**:
   - Calls `POST ${SUPABASE_URL}/rest/v1/rpc/can_list_inspections` (`rpcSingle`, 1 attempt, `3000 ms` timeout) with `{ p_tenant_id: q.tenantId, p_site_id: q.siteId ?? null }` and the caller's Bearer JWT.
   - If `false`, returns `{ rows: [], nextCursor: null }` immediately and skips both `v_memberships` and `v_inspections`.
   - If non-boolean, throws `502 BadGatewayException('database_error')`.
4. **Own Membership Lookup when `mine=true` (`InspectionReadService.ownMembershipId`)**:
   - Queries `api.v_memberships` (`select=membershipId&id=eq.${userId}&workspaceId=eq.${tenantId}&limit=1`) under the caller's JWT and sets `query.inspectorMembershipId = eq.${mid}`. If no readable membership exists, returns `{ rows: [], nextCursor: null }` without querying `v_inspections`.
5. **View Query (`api.v_inspections`, ordered by `updatedAt.desc,id.desc`)**:
   - Selects `LIST_COLUMNS` (14 columns, excluding `answers`).
   - **Page 1 (no `cursor`)**: Issues 1 PostgREST `select` query.
   - **Page 2+ (with `cursor = { t, i }`)**: Issues split-predicate keyset range queries with `offset: '0'`:
     - **Range Query 1 (Tie-group continuation)**: `updatedAt=eq.${cur.t}&id=lt.${cur.i}&limit=${limit}&offset=0`.
     - **Range Query 2 (Older timestamps, conditional)**: Executed **only when `rows.length < limit`**, with `updatedAt=lt.${cur.t}&limit=${limit - rows.length}&offset=0`.
6. **Next Cursor Header**:
   - When `rows.length === limit` and the last row has `id` and `updatedAt`, sets `X-Next-Cursor: encodeCursor('list', { t: last.updatedAt, i: last.id })`.

---

## 4. Candidate Evaluation & Decision

- **Candidate A — Existing Split-Predicate Keyset Pagination (Retained)**:
  - Retained unchanged in `src/inspections/read.service.ts`.
  - **Verified in Node.js / Mocked HTTP**: Produces identical row ordering and pagination boundaries to single-query `OR` keyset pagination and `OFFSET` pagination across all 5,061 synthetic Tenant 1 rows (`limit=50` and `limit=100`), issues 1 `v_inspections` query on Page 1 and on full tie-group cursor pages, and issues 2 `v_inspections` queries on partial/empty tie-group cursor pages.
- **Candidate B — Single-Query `OR` Keyset (`or=(updatedAt.lt.t,and(updatedAt.eq.t,id.lt.i))`) (Not Adopted — `INCONCLUSIVE` / `BLOCKED` on SQL evidence)**:
  - While a single `OR` predicate reduces PostgREST select calls from 2 to 1 on cursor pages where the tie group does not fill `limit`, live PostgreSQL 17 `EXPLAIN (ANALYZE, BUFFERS, SETTINGS, VERBOSE)` benchmarking comparing the disjunctive `OR` plan against the split conjunctive range queries under `api.v_inspections` RLS is **`BLOCKED`** in this container (no PostgreSQL 17 runtime or Scratch SQL migration/seed files mounted).
  - Additionally, existing K-branch contract tests (`src/inspections/keyset-walk.spec.ts:22`, `src/inspections/keyset.http.spec.ts:49-53`) explicitly assert that `query.or` is not sent on `v_inspections`. Per Section 5 (*"If no candidate is demonstrably better, retain the existing implementation and report the evidence. Do not force a speculative optimization into the code"*), the split-predicate implementation is retained unchanged.
- **Candidate C — Assigned-Only RPC (`api.list_assigned_inspections`) (Rejected — `BLOCKED`)**:
  - At the time of the sandbox session, migrations 099, 100, and 101 and the DDL/grants/parameters for `api.list_assigned_inspections` were unavailable to the sandbox. Not implemented or called. Availability in the real repositories was not re-checked during integration.
- **Candidate D — `OFFSET` Pagination (Comparison Baseline Only)**:
  - Used only as a reference baseline in the equivalence tests and in-memory benchmark script.

---

## 5. In-Memory Benchmark Results & Blocked PostgreSQL 17 Experiments

### 5.1 Scope Warning (`VERIFIED` in-memory JS only / `NOT PROVEN` in PostgreSQL)

The measurements below come from `node scripts/benchmark-inspection-list.mjs` running on Node.js 22 (`linux-x64`) inside the container.
- **What is measured (`VERIFIED`)**: Node.js cursor encoding/decoding, query parameter construction, and in-memory JavaScript array filtering across a 5,061-row Tenant 1 / 500-row Tenant 2 synthetic dataset (100 iterations per page/limit combination), plus exact row-by-row equivalence across all three pagination strategies.
- **What is NOT measured (`NOT PROVEN` / `BLOCKED`)**:
  - Does **not** execute PostgreSQL queries or PostgREST HTTP requests.
  - Does **not** prove a PostgreSQL query-plan improvement or index scan change.
  - Does **not** prove RLS scan reduction in PostgreSQL.
  - Does **not** prove TEST performance improvement.
  - Does **not** constitute a PostgreSQL 17 database benchmark.

### 5.2 In-Memory JavaScript Model Measurements (`node scripts/benchmark-inspection-list.mjs`, 100 iterations)

| `limit` | Page | Row Equivalence | Split-Predicate In-Memory (`p50` / `p95` / `max` ms) | Split Simulated PostgREST Calls (RPC + View) | Single-`OR` In-Memory (`p50` / `p95` / `max` ms) | Single-`OR` Simulated PostgREST Calls (RPC + View) | Offset In-Memory (`p50` / `p95` / `max` ms) | Offset Simulated PostgREST Calls (RPC + View) |
|---:|---:|:---:|---:|---:|---:|---:|---:|---:|
| 50 | Page 1 | `VERIFIED` | 0.0020 / 0.0034 / 0.0592 | 2 (1 RPC + 1 view) | 0.0023 / 0.0099 / 0.1078 | 2 (1 RPC + 1 view) | 0.0005 / 0.0026 / 0.0426 | 2 (1 RPC + 1 view) |
| 50 | Page 2 | `VERIFIED` | 0.3229 / 0.5182 / 0.5335 | 3 (1 RPC + 2 view) | 0.2045 / 0.5491 / 0.7781 | 2 (1 RPC + 1 view) | 0.0006 / 0.0015 / 0.0066 | 2 (1 RPC + 1 view) |
| 50 | Page 7 | `VERIFIED` | 0.3214 / 0.4259 / 0.4945 | 3 (1 RPC + 2 view) | 0.2020 / 0.5313 / 0.5836 | 2 (1 RPC + 1 view) | 0.0006 / 0.0011 / 0.0038 | 2 (1 RPC + 1 view) |
| 50 | Page 10 | `VERIFIED` | 0.3215 / 0.4453 / 0.5412 | 3 (1 RPC + 2 view) | 0.2006 / 0.4424 / 0.6758 | 2 (1 RPC + 1 view) | 0.0006 / 0.0009 / 0.0015 | 2 (1 RPC + 1 view) |
| 50 | Page 20 | `VERIFIED` | 0.3095 / 0.4261 / 0.6841 | 3 (1 RPC + 2 view) | 0.1998 / 0.2568 / 0.5887 | 2 (1 RPC + 1 view) | 0.0006 / 0.0009 / 0.0014 | 2 (1 RPC + 1 view) |
| 100 | Page 1 | `VERIFIED` | 0.0021 / 0.0060 / 0.0149 | 2 (1 RPC + 1 view) | 0.0021 / 0.0092 / 0.0258 | 2 (1 RPC + 1 view) | 0.0005 / 0.0023 / 0.0060 | 2 (1 RPC + 1 view) |
| 100 | Page 2 | `VERIFIED` | 0.3261 / 0.4148 / 0.5194 | 3 (1 RPC + 2 view) | 0.2090 / 0.4704 / 0.7076 | 2 (1 RPC + 1 view) | 0.0005 / 0.0011 / 0.0030 | 2 (1 RPC + 1 view) |
| 100 | Page 7 | `VERIFIED` | 0.3154 / 0.5212 / 0.7414 | 3 (1 RPC + 2 view) | 0.2001 / 0.2569 / 0.4486 | 2 (1 RPC + 1 view) | 0.0004 / 0.0007 / 0.0014 | 2 (1 RPC + 1 view) |
| 100 | Page 10 | `VERIFIED` | 0.3078 / 0.5050 / 0.6999 | 3 (1 RPC + 2 view) | 0.1982 / 0.2769 / 0.6467 | 2 (1 RPC + 1 view) | 0.0005 / 0.0017 / 0.0167 | 2 (1 RPC + 1 view) |
| 100 | Page 20 | `VERIFIED` | 0.3080 / 0.4959 / 0.7003 | 3 (1 RPC + 2 view) | 0.2076 / 0.3029 / 0.6278 | 2 (1 RPC + 1 view) | 0.0005 / 0.0008 / 0.0031 | 2 (1 RPC + 1 view) |

### 5.3 Specific Experiments That Remain `BLOCKED` / `NOT PROVEN`

1. **Scratch PostgreSQL 17 `EXPLAIN (ANALYZE, BUFFERS, SETTINGS, VERBOSE)` Benchmark (`BLOCKED`)**:
   - **Blocker**: PostgreSQL 17 (`postgres`, `psql`, `pg_ctl`) is not installed in the AI Studio container image, and the Scratch SQL migration chain (`001`–`095`), labelled authorization shim SQL files, and 5,061/500 synthetic seed SQL scripts are not present in `/app/applet`.
   - **What remains unproven**: Actual PostgreSQL 17 execution times (`p50`, `p95`, `max`), shared buffer hits/reads, and `EXPLAIN ANALYZE` plans comparing Split-Predicate (`updatedAt = t AND id < i` + `updatedAt < t`) vs. Single-`OR` (`(updatedAt < t) OR (updatedAt = t AND id < i)`) vs. `OFFSET` on `api.v_inspections` for Pages 1, 2, 7, 10, and 20.
2. **Assigned-Only RPC (`api.list_assigned_inspections`) Evaluation (`BLOCKED`)**:
   - **Blocker (at the time of the sandbox session)**: Migrations 099, 100, and 101 were missing from the repositories available to the sandbox; no DDL, parameter list, grants, or RLS interaction specification was available for `api.list_assigned_inspections`. This was a sandbox-session limitation, not a verified statement about the current repositories.
3. **Live TEST Authorization Function Profiling (`NOT PROVEN` / `BLOCKED`)**:
   - **Blocker**: The actual TEST-deployed bodies of `private.phase1_permission_allowed` and `private.legacy_global_hse_permission_allowed` and actual TEST index definitions are unavailable, and connecting to TEST is prohibited.
4. **PostgreSQL 17 Scratch CI Job & Separate G5 Catalog CI (PR #26) (`BLOCKED`)**:
   - **Blocker**: Because the database migrations and Scratch seed SQL files live outside this backend repository tree, a PG17 service container job in this repository cannot run migrations without fabricating schema files. Likewise, the G5 catalog CI failure on PR #26 belongs to the separate database repository.

---

## 6. Authorization & Data-Correctness Regression Coverage (`VERIFIED` in Mocked HTTP/Service Tests)

Added `src/inspections/list-performance-regression.spec.ts` (21 tests, all passing against the real NestJS controller, DTO validation pipes, cursor codec, and `InspectionReadService` with an in-memory PostgREST mock):

1. **Tenant Isolation**:
   - Tenant A user querying Tenant B returns `{ rows: [], nextCursor: null }` with zero `v_inspections` queries.
   - Tenant B user querying Tenant A returns `{ rows: [], nextCursor: null }` with zero `v_inspections` queries.
   - Replaying a cursor minted in Tenant A against Tenant B scopes both range queries (`tie` and `older`) strictly to `workspaceId=eq.<Tenant B>`.
2. **Site Scope & Superadmin Scope**:
   - Site-scoped user authorized for `SITE_A1` receives only `SITE_A1` records (with or without `siteId` parameter) and receives `{ rows: [], nextCursor: null }` with zero `v_inspections` queries when requesting unauthorized `SITE_A2`.
   - Superadmin sees all sites (`SITE_A1`, `SITE_A2`) within `TENANT_A` and zero records from `TENANT_B`.
3. **Assigned-Only & `mine=true` Scope**:
   - Assigned-only user receives only records matching their own `inspectorMembershipId`.
   - Broader site user retains visibility across multiple inspectors at `SITE_A1`.
   - Verifies `api.list_assigned_inspections` is never called.
4. **Permission Gate (`api.can_list_inspections`)**:
   - `false` returns `{ rows: [], nextCursor: null }` and skips `v_memberships` and `v_inspections` even when `mine=true` and `cursor` are passed.
   - Non-boolean gate answers (`null`, `undefined`, `'true'`, `'false'`, `1`, `0`, `{}`, `[]`) throw `502 BadGatewayException('database_error')` and never query views.
5. **5,061-Row Cursor Walk Equivalence & Boundary Conditions**:
   - Full cursor walk of 5,061 Tenant A records at `limit=50` (102 pages) and `limit=100` (51 pages) has zero duplicates, zero missing rows, and exact page-for-page equivalence with Single-`OR` and `OFFSET`.
   - Full tie-group cursor (`>= limit` tied rows) executes only 1 `v_inspections` query.
   - Final record of a tie group returns 0 rows on Query 1 and fetches the full `limit` rows on Query 2 (`updatedAt < cur.t`).

---

## 7. Changed-File Manifest & SHA-256 Hashes (`VERIFIED`)

| File Path | Action | SHA-256 |
|---|---|---|
| `.github/workflows/ci.yml` | Added | `227df20484193044ef67cb84cf08407adb794ae63de91e49b14896062a56a60d` |
| `eslint.config.mjs` | Modified | `3e42b3a1eae45dd01a09c6fb445f89653d9703750114aaa9c0d372f51ef71337` |
| `src/inspections/list-performance-regression.spec.ts` | Added | `3d26cf04fad7ff2efecf1b1b292a9283ddd778229bd4120a4d0a1c8384e10bcb` |
| `scripts/benchmark-inspection-list.mjs` | Added | `401ab400354cb8b3816d79b77c66ba5546433fb3587fcbc163be6f68dbfd3d2c` |
| `worker/package-lock.json` | Added | `dde7d2ba265da6d7b309993b9112d7f47a063e419496da87d09aa37a344dd360` |
| `docs/README.md` | Modified | `54cf9444697f9d6825a7e1d93b257d2050294fe24b7e7d0c8c7774127d76f118` |
| `src/main.ts` | Reverted (Unchanged from `acc4387f`) | `727aa3d75f1a2c2bd02c4df3dfd952fb4924cf94d84c3b8bf1fb83f236243845` |
| `package.json` | Reverted (Unchanged from `acc4387f`) | `95278fb632f40817d59bc51f4c22d4969cf12738ab0e6c985b3e20b44a1faed3` |

---

## 8. Instructions for Instinct to Apply and Verify the Patch

```bash
# 1. Clone the isolated Gemini sandbox repository and checkout baseline K commit acc4387f
git checkout acc4387f8267550a5ab531112e8bbb6609c634ac  # sandbox-session baseline; on the integration branch the work sits on 8b34cd946b84cafa1a89f6320816dacd1e738a03
git checkout -b gemini/inspection-list-performance

# 2. Apply the unified diff patch
git apply inspection-list-performance.patch

# 3. Verify SHA-256 hashes of all modified/added files
sha256sum \
  .github/workflows/ci.yml \
  eslint.config.mjs \
  src/inspections/list-performance-regression.spec.ts \
  scripts/benchmark-inspection-list.mjs \
  worker/package-lock.json \
  docs/README.md \
  docs/inspection-list-performance-handoff.md

# 4. Run full local verification suite
npm ci
npm run lint
npm test -- --ci --runInBand
npm run test:e2e -- --ci --runInBand
npm run build
npm run worker:install
npm run worker:build
node scripts/benchmark-inspection-list.mjs

# 5. Commit and push to the isolated Gemini sandbox branch (never force-push, never push to original repos)
git add \
  .github/workflows/ci.yml \
  eslint.config.mjs \
  src/inspections/list-performance-regression.spec.ts \
  scripts/benchmark-inspection-list.mjs \
  worker/package-lock.json \
  docs/README.md \
  docs/inspection-list-performance-handoff.md
git commit -m "test(inspections): add list pagination regression suite and harden CI"
git push -u origin gemini/inspection-list-performance
```
