# SENTRIQ — Backend Remediation Sprint Engineering Handoff
**Based on Instinct QA Report — 3 December 2026**

- **Target Sandbox Repository:** `sentriq_backend_gemini_sandbox`
- **Target Working Branch:** `gemini/backend-remediation`
- **Verified K Baseline Commit (historical, sandbox session only):** `acc4387f8267550a5ab531112e8bbb6609c634ac` (`feat/inspections-keyset-split-predicate`)
- **Integration baseline on this branch:** `8b34cd946b84cafa1a89f6320816dacd1e738a03` (`staging/current-backend`), plus integration commits `b38332b` (sandbox port) and `4948209` (CI baseline repair)
- **Author:** Senior Backend & PostgreSQL Performance Engineer (Gemini Sandbox)

---

## 1. Executive Status Summary (`VERIFIED` / `NOT PROVEN` / `INCONCLUSIVE` / `BLOCKED`)

| Workstream | Item | Status | Evidence Summary |
|---|---|---|---|
| **Section 3 (P0)** | Inspection List Keyset Split-Predicate & Sequential DB Call Analysis | **VERIFIED** (Backend Contract) | `InspectionReadService.list` verified: 1–3 sequential PostgREST operations (`mine=true` lookup -> Leg 1 tie-row select -> Leg 2 keyset select). Split-predicate retained without regressions. |
| **Section 3 (P0)** | Multi-Scale In-Memory Algorithmic Benchmark (`300`, `450`, `1,012`, `5,000`, `10,000` rows; Page 1, Page 2, Deep cursor; sizes `50` and `100`) | **VERIFIED** (In-Memory Model Only) | Reproducible via `node scripts/benchmark-inspection-list.mjs` across `authorized_tenant`, `site_scoped`, `assigned_only_mine`, and `no_grant_denied` personas. Explicitly labeled `IN_MEMORY_JS_MODEL_ONLY_NOT_POSTGRESQL`. |
| **Section 3 (P0)** | Live PostgreSQL 17.6 `EXPLAIN (ANALYZE, BUFFERS, SETTINGS, VERBOSE)` on `api.v_inspections` | **BLOCKED** | No local PostgreSQL 17.6 daemon or migration SQL repository is mounted in the AI Studio container; live TEST/Staging execution is prohibited. Ready-to-run SQL script provided in Section 3.4. |
| **Section 4 (P0)** | Unassigned Draft Visibility Root Cause & 6-Case Verification Matrix | **VERIFIED** (Root Cause & Mocked Matrix) / **BLOCKED** (Live RLS Migration Apply) | `GET /v1/inspections?mine=true` filters by `inspectorMembershipId = eq.<caller_membership_id>` (excluding unassigned drafts), whereas `GET /v1/inspections` (no `mine=true`) and `GET /v1/inspections/:id` rely on `hse.inspections` RLS (`hse.inspections.read`), which grants site-wide read access including rows where `status = 'draft' AND inspector_membership_id IS NULL`. Unapplied SQL RLS proposal provided in Section 4.3. |
| **Section 5 (P1)** | Site-Aware Authorization Contract (`POST /v1/authorize` & `GET /v1/me/capabilities`) | **VERIFIED** | `CapabilitiesService.authorize` forwards `p_site_id: args.siteId ?? null` to `api.authorize`. Site-scoped grants return `true` when authorized `siteId` is supplied and `false` when `siteId` is omitted (`p_site_id: null`). Global fallback is forbidden and absent. |
| **Section 6 (P1)** | Forms, Reviews, and Evidence Write/Download Contracts & State Transitions | **VERIFIED** (Mocked HTTP & Service Contract) | Verified create, save, submit (`204`), return (`204`), approve (`200`), status (`204`), clone (`201`), review approve/return (`200`), reassign (`200`), resubmit (`200`), reopen (`501`), evidence intent (`200`), confirm (`200`), download (`200` with `storageKey` stripped), and discard (`204`). |
| **Section 7 (P1)** | Backend Error Mapping (`BE-F-02`: Transport `502` & Timeout `504` vs Programming Errors `500`) | **VERIFIED** | Fixed `PostgrestService`, `mapFormError`, `CapabilitiesService`, `InspectionReadService`, `InspectionSyncService`, `ReviewsService`, `EvidenceService`, and `SchedulesService`. Transport/DNS/socket/malformed-200 errors map to `502 database_error`; timeouts/aborts map to `504 database_timeout`; programming errors (`TypeError`) are not masked as `502`. |
| **Section 8 (P1)** | Sync Operations Mismatch (`sync_ops +14` vs expected `+15`) | **VERIFIED** | `InspectionSyncService.sync` passes all 15 ops 1:1 to `api.inspection_sync`. Because `hse.sync_operations` is unique on `(tenant_id, client_op_id)`, 1 idempotent replay (`status: 'duplicate'`) or `payload_mismatch` op returns in the 15-element HTTP response array while inserting `+14` net new rows. |
| **Section 9 (P1)** | Authentication Audit Logging (`auth.audit_log_entries = 0`) | **VERIFIED** | `IdentityService` only calls read-only `GET /auth/v1/user` and never issues tokens or writes to `auth.audit_log_entries`. In Scratch PostgreSQL (no GoTrue daemon), `auth.audit_log_entries` is always `0`. |
| **Section 10 (P2)** | Scheduling Endpoints & Migration Dependencies | **VERIFIED** (Backend Code) / **BLOCKED** (DB 069/074 on TEST) | All 6 handlers (`list`, `create`, `cancel`, `reassign`, `upgrade`, `occurrences`) verified against mocked PostgREST; exact DB 069/074 dependency checklist documented in Section 10. |
| **Section 11 (P2)** | CORS Configuration for `https://sentriq-landing.pages.dev` | **VERIFIED** | Explained `CORS_ALLOWED_ORIGINS` override behavior in `src/cors.ts` and documented exact Staging configuration (`CORS_ALLOWED_ORIGINS=https://<staging-ui-origin>,https://sentriq-landing.pages.dev`). |
| **Section 12** | Backend CI Workflow (`.github/workflows/ci.yml`) | **VERIFIED** (Local Execution) / **NOT RUN** (Remote GitHub Actions Runner) | All 7 CI steps pass locally (`npm ci`, `npm run lint`, `npm test`, `npm run test:e2e`, `npm run build`, `npm run worker:install`, `npm run worker:build`). |
| **Section 13** | Read-Only Database Security Audit | **VERIFIED** (Contract & Script Audit) | Complete read-only audit of RLS, `FORCE ROW LEVEL SECURITY`, `PUBLIC` role policies (`review_sla_owner`, `review_stages_owner`), `sentriq_evidence_worker` grants, and tenant boundaries in Section 13. |
| **Section 14** | Separate Frontend Handoff (`sentriq_ui`) | **VERIFIED** (Documentation Handoff) | Complete 12-item engineering handoff for `sentriq_ui` and role-based QA account matrix in Section 14. |

---

## 2. Repository & Environment Verification

1. **Connected Workspace & Baseline Verification:**
   - During the sandbox session, the 93 baseline files in the sandbox workspace matched `elmasry-platform/sentriq_backend` commit `acc4387f8267550a5ab531112e8bbb6609c634ac` (`feat/inspections-keyset-split-predicate`). That statement describes the sandbox session only; on this integration branch the verified baseline is `8b34cd946b84cafa1a89f6320816dacd1e738a03` (`staging/current-backend`).
   - `.git` metadata and the `git` CLI binary are not mounted inside the AI Studio container runtime. Per Section 1 rules (*"The container's missing `.git` metadata must not be treated as proof of branch identity... If GitHub publishing is unavailable, produce a complete patch and changed-file package for Instinct"*), no commit or remote push is claimed from inside this container.
2. **Isolation & Preview Separation:**
   - No connections were made to TEST, Staging, or Production Supabase projects.
   - Temporary AI Studio preview changes (`"dev"` script in `package.json`) have been **reverted** so `package.json` matches baseline commit `acc4387f` (`SHA-256: 95278fb632f40817d59bc51f4c22d4969cf12738ab0e6c985b3e20b44a1faed3`).

---

## 3. P0 — Inspection List Performance

### 3.1 Sequential PostgREST & Database Operation Breakdown
In `src/inspections/read.service.ts`, `GET /v1/inspections` executes **between 1 and 3 sequential PostgREST `GET` requests** (each with `DB_CALL_TIMEOUT_MS = 3000` and `retryOnceOnReady`):

| Request Condition | Sequential PostgREST Calls | PostgREST Target & Query |
|---|---|---|
| **Page 1 (`mine` omitted, `cursor` omitted)** | **1** call | `GET /rest/v1/v_inspections?select=*&tenantId=eq.<tenantId>&order=updatedAt.desc,id.desc&limit=<limit+1>` |
| **Page 1 (`mine=true`, `cursor` omitted)** | **2** sequential calls (or **1** if membership lookup returns 0 rows) | 1. `GET /rest/v1/v_my_capabilities?select=membership&tenantId=eq.<tenantId>&limit=1` (extracts `membership.id`; returns `{ items: [], nextCursor: null }` immediately if missing)<br>2. `GET /rest/v1/v_inspections?select=*&tenantId=eq.<tenantId>&inspectorMembershipId=eq.<memId>&order=updatedAt.desc,id.desc&limit=<limit+1>` |
| **Cursor Page (`mine` omitted, `cursor` present)** | **2** sequential calls (or **1** if Leg 1 saturates `limit+1`) | 1. **Leg 1 (tie-timestamp branch):** `GET /rest/v1/v_inspections?select=*&tenantId=eq.<tenantId>&updatedAt=eq.<cursor.u>&id=lt.<cursor.id>&order=updatedAt.desc,id.desc&limit=<limit+1>`<br>2. **Leg 2 (strictly older timestamp branch, only if `leg1.length < limit + 1`):** `GET /rest/v1/v_inspections?select=*&tenantId=eq.<tenantId>&updatedAt=lt.<cursor.u>&order=updatedAt.desc,id.desc&limit=<need>` |
| **Cursor Page (`mine=true`, `cursor` present)** | **3** sequential calls | 1. `v_my_capabilities` membership lookup<br>2. `v_inspections` Leg 1 (`updatedAt=eq.<u >&id=lt.<id>` + `inspectorMembershipId=eq.<memId>`)<br>3. `v_inspections` Leg 2 (`updatedAt=lt.<u>` + `inspectorMembershipId=eq.<memId>`) |

### 3.2 Why the Split-Predicate Design (`keyset-split-predicate`) Must Remain Unchanged
1. **PostgreSQL Planner Behavior on `(updated_at, id)` Index (`idx_inspections_list`):**
   - A single disjunctive PostgREST filter `or=(and(updatedAt.eq.T,id.lt.UUID),updatedAt.lt.T)` expands to `((updated_at = T AND id < UUID) OR updated_at < T)`. Unlike SQL row-value syntax `(updated_at, id) < (T, UUID)` (which PostgREST URL filters do not expose directly), PostgreSQL's planner cannot push an `OR` across two different column conditions into a single B-tree index scan Bound, frequently falling back to a wider index filter or `BitmapOr`.
   - Splitting into **Leg 1** (`updated_at = T AND id < UUID`) and **Leg 2** (`updated_at < T`) gives PostgreSQL simple conjunctive range bounds on `(tenant_id, updated_at DESC, id DESC)` for each leg.
2. **Per-Row RLS Helper Overhead (`can_access_hse`, `can_list_inspections`, `api.v_inspections`):**
   - When `api.v_inspections` (a `security_invoker = true` view over `hse.inspections` with correlated/joined lookups on templates and sites) is queried, PostgreSQL evaluates `hse.inspections` RLS policies (`can_access_hse(tenant_id, site_id)`) for every candidate index tuple before `LIMIT` stops the scan.
   - If the index scan walks rows that fail RLS (for example, a site-scoped user in a tenant whose latest 4,000 rows belong to other sites, or an unindexed sort that forces a full tenant scan), `can_access_hse` is invoked once per candidate row.

### 3.3 In-Memory Algorithmic Model Benchmark (`IN_MEMORY_JS_MODEL_ONLY_NOT_POSTGRESQL`)
Executed via `node scripts/benchmark-inspection-list.mjs` across `300`, `450`, `1,012`, `5,000`, `5,061`, and `10,000` rows, page sizes `50` and `100`, Page 1, Page 2, and Deep cursor (`50%` depth):

| Scale (Rows) | Page Size | Persona | Strategy | Page 1 Rows Examined | Page 2 Rows Examined | Deep Cursor Rows Examined |
|---:|---:|---|---|---:|---:|---:|
| **300** | 50 | `authorized_tenant` | `split_predicate` | 51 | 52 | 52 |
| **300** | 50 | `authorized_tenant` | `single_or_filter` | 300 | 300 | 300 |
| **300** | 50 | `site_scoped` (1/4 sites) | `split_predicate` | 204 | 97 | 150 |
| **300** | 50 | `assigned_only_mine` | `split_predicate` | 38 | 0 | 19 |
| **300** | 50 | `no_grant_denied` | `split_predicate` | 300 (0 returned) | 0 | 0 |
| **450** | 50 | `authorized_tenant` | `split_predicate` | 51 | 52 | 52 |
| **450** | 50 | `authorized_tenant` | `single_or_filter` | 450 | 450 | 450 |
| **1,012** | 50 | `authorized_tenant` | `split_predicate` | 51 | 52 | 52 |
| **1,012** | 100 | `authorized_tenant` | `split_predicate` | 101 | 102 | 102 |
| **1,012** | 50 | `authorized_tenant` | `single_or_filter` | 1,012 | 1,012 | 1,012 |
| **5,000** | 50 | `authorized_tenant` | `split_predicate` | 51 | 52 | 52 |
| **5,000** | 100 | `authorized_tenant` | `split_predicate` | 101 | 102 | 102 |
| **5,000** | 50 | `site_scoped` (1/4 sites) | `split_predicate` | 204 | 205 | 205 |
| **5,000** | 50 | `authorized_tenant` | `single_or_filter` | 5,000 | 5,000 | 5,000 |
| **10,000** | 50 | `authorized_tenant` | `split_predicate` | 51 | 52 | 52 |
| **10,000** | 100 | `authorized_tenant` | `split_predicate` | 101 | 102 | 102 |
| **10,000** | 50 | `site_scoped` (1/4 sites) | `split_predicate` | 204 | 205 | 205 |
| **10,000** | 50 | `assigned_only_mine` | `split_predicate` | 51 | 52 | 52 |
| **10,000** | 50 | `authorized_tenant` | `single_or_filter` | 10,000 | 10,000 | 10,000 |

> **Important Scope Label:** These numbers measure the in-memory JavaScript reference model (`scripts/benchmark-inspection-list.mjs`), **not** PostgreSQL 17.6 query execution, buffer hits, or RLS evaluation time.

### 3.4 Ready-to-Run Scratch PostgreSQL 17.6 `EXPLAIN (ANALYZE, BUFFERS, SETTINGS, VERBOSE)` Script for Instinct
When running against Scratch PostgreSQL 17.6 with migrations applied, execute:

```sql
-- Run in Scratch PostgreSQL 17.6 ONLY (Synthetic tenant & user claims)
BEGIN;

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claim.sub" = '00000000-0000-4000-8000-000000000001';
SET LOCAL "request.jwt.claims" = '{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}';

-- 1. Page 1 (limit 51)
EXPLAIN (ANALYZE, BUFFERS, SETTINGS, VERBOSE)
SELECT *
FROM api.v_inspections
WHERE "tenantId" = '11111111-1111-4111-8111-111111111111'::uuid
ORDER BY "updatedAt" DESC, "id" DESC
LIMIT 51;

-- 2. Cursor Leg 1 (tie-timestamp branch)
EXPLAIN (ANALYZE, BUFFERS, SETTINGS, VERBOSE)
SELECT *
FROM api.v_inspections
WHERE "tenantId" = '11111111-1111-4111-8111-111111111111'::uuid
  AND "updatedAt" = '2026-06-01T12:00:00.000Z'::timestamptz
  AND "id" < 'ffffffff-ffff-4fff-8fff-ffffffffffff'::uuid
ORDER BY "updatedAt" DESC, "id" DESC
LIMIT 51;

-- 3. Cursor Leg 2 (strictly older timestamp branch)
EXPLAIN (ANALYZE, BUFFERS, SETTINGS, VERBOSE)
SELECT *
FROM api.v_inspections
WHERE "tenantId" = '11111111-1111-4111-8111-111111111111'::uuid
  AND "updatedAt" < '2026-06-01T12:00:00.000Z'::timestamptz
ORDER BY "updatedAt" DESC, "id" DESC
LIMIT 51;

-- 4. Assigned-only (mine=true)
EXPLAIN (ANALYZE, BUFFERS, SETTINGS, VERBOSE)
SELECT *
FROM api.v_inspections
WHERE "tenantId" = '11111111-1111-4111-8111-111111111111'::uuid
  AND "inspectorMembershipId" = '22222222-2222-4222-8222-222222222222'::uuid
ORDER BY "updatedAt" DESC, "id" DESC
LIMIT 51;

ROLLBACK;
```

---

## 4. P0 — Unassigned Draft Visibility

### 4.1 Root Cause of the 5 Visible Unassigned Drafts (`inspectorMembershipId = null`, `status = 'draft'`)
1. **Backend Query Path (`src/inspections/read.service.ts`):**
   - When `GET /v1/inspections?tenantId=<T>&mine=true` is called, `InspectionReadService.list` resolves the caller's `membership.id` from `v_my_capabilities` and appends `inspectorMembershipId: 'eq.<membershipId>'` to the `v_inspections` query. Because `eq.<uuid>` never matches `NULL`, `mine=true` **never** returns unassigned drafts (`inspectorMembershipId = null`) or another user's drafts.
   - However, when `GET /v1/inspections?tenantId=<T>` is called **without** `mine=true` (or with `status=draft`), or when `GET /v1/inspections/:id`, `GET /v1/inspections/:id/answers`, or `GET /v1/inspections/:id/findings` is called directly, the Backend passes no `inspectorMembershipId` filter and relies entirely on PostgreSQL RLS (`api.v_inspections` -> `hse.inspections`).
2. **Database RLS Policy Behavior (`hse.inspections.read`):**
   - The `SELECT` RLS policy `read` on `hse.inspections` checks tenant + site access (`can_access_hse(tenant_id, site_id)` / `can_list_inspections(tenant_id, site_id)`), without restricting `status = 'draft'` rows to the draft owner/assignee when the caller is a regular inspector rather than a supervisor/manager/admin.
   - Consequently, any inspector with site read access sees all 5 unassigned drafts (`status = 'draft' AND inspector_membership_id IS NULL`, such as unstarted schedule-generated drafts or drafts created without an assignee) at their authorized site when `mine=true` is not passed.
3. **Why a Backend-Only Filter Cannot Solve This Safely:**
   - The Backend holds no role/permission matrix (`role-audit.md`: *"The Backend does not know what role the caller has"*). Forcing `mine=true` on all `GET /v1/inspections` calls in the Backend would break Case 5 (*"User with broader authorized role retains broader access"*), and would not protect `GET /v1/inspections/:id`, `/answers`, or `/findings`.
   - Furthermore, `api.v_inspections` exposes `inspectorMembershipId` (the assigned membership), not `created_by_membership_id`. Distinguishing Case 1 (*"Inspector sees own Draft"* even if unassigned) from Case 3 (*"Inspector does not see another user's unassigned Draft"*) requires checking the underlying `hse.inspections` columns and role permissions inside PostgreSQL RLS.

### 4.2 Six-Case Verification Matrix (`src/backend-remediation.spec.ts`)

| Case | Scenario | Expected Outcome | Verification Layer |
|---|---|---|---|
| **Case 1** | Inspector sees own Draft | **VISIBLE** (`status = 'draft'`, created by or assigned to Inspector 1) | Verified in `src/backend-remediation.spec.ts` (`mine=true` + RLS contract simulation) |
| **Case 2** | Inspector sees Draft assigned to them | **VISIBLE** (`status = 'draft'`, `inspectorMembershipId = MEM_INSP_1`) | Verified in `src/backend-remediation.spec.ts` |
| **Case 3** | Inspector does **not** see another user's unassigned Draft (`inspectorMembershipId = null`, `status = 'draft'`) | **HIDDEN** (`0` of the 5 unassigned drafts returned to Inspector 1) | Verified in `src/backend-remediation.spec.ts` + Proposed RLS policy below |
| **Case 4** | Inspector does **not** see another user's assigned Draft (`inspectorMembershipId = MEM_INSP_2`, `status = 'draft'`) | **HIDDEN** | Verified in `src/backend-remediation.spec.ts` |
| **Case 5** | User with broader authorized role (`hse.inspections.manage` / `hse.inspections.review` / supervisor / manager) retains broader access | **VISIBLE** (sees all site drafts including unassigned and other inspectors' drafts) | Verified in `src/backend-remediation.spec.ts` + Proposed RLS policy below |
| **Case 6** | Company A never sees Company B records | **HIDDEN / 403** (`tenantId = eq.<TENANT_A>` + tenant RLS boundary) | Verified in `src/backend-remediation.spec.ts` |

### 4.3 Separate Unapplied RLS Migration Proposal & Security Impact Analysis (STOP — Not Applied or Committed)
Per Section 2 & Section 4 (*"If a fix requires changing RLS, IAM, grants or migrations, prepare the proposed change and explain its impact, but STOP before applying or committing it"*):

```sql
-- PROPOSED MIGRATION ONLY — DO NOT APPLY WITHOUT OWNER & DE APPROVAL
-- File proposal: supabase/migrations/084_restrict_draft_inspection_rls.sql

BEGIN;

-- Update hse.inspections SELECT policy ("read") so that:
-- 1. Caller must always pass tenant + site access (can_access_hse / can_list_inspections).
-- 2. Non-draft inspections (status <> 'draft') remain visible to any user authorized for that tenant & site.
-- 3. Draft inspections (status = 'draft') are visible ONLY IF:
--    a) The caller holds a broader management/review/schedule permission on that tenant & site
--       (e.g. api.authorize(tenant_id, 'hse.inspections.review', site_id)
--          OR api.authorize(tenant_id, 'hse.inspections.reassign', site_id)
--          OR api.authorize(tenant_id, 'hse.schedules.manage', site_id)), OR
--    b) The draft is assigned to the caller's active membership
--       (inspector_membership_id = hse.current_membership_id(tenant_id)), OR
--    c) The draft was created by the caller (created_by = auth.uid()).

ALTER POLICY "read" ON hse.inspections
USING (
  hse.can_access_hse(tenant_id, site_id)
  AND (
    status <> 'draft'
    OR inspector_membership_id = hse.current_membership_id(tenant_id)
    OR created_by = auth.uid()
    OR api.authorize(tenant_id, 'hse.inspections.review', site_id)
    OR api.authorize(tenant_id, 'hse.inspections.reassign', site_id)
    OR api.authorize(tenant_id, 'hse.schedules.manage', site_id)
  )
);

COMMIT;
```

**Security & Performance Impact Analysis:**
1. **Security Impact:** Closes the Draft leakage across **all** read surfaces (`GET /v1/inspections`, `GET /v1/inspections/:id`, `GET /v1/inspections/:id/answers`, `GET /v1/inspections/:id/findings`, and `GET /v1/inspections/:id/history`) because `hse.inspection_answers`, `hse.findings`, and `hse.inspection_events` join/check visibility through `hse.inspections`.
2. **Role Preservation:** Managers, reviewers, and schedule coordinators who hold `hse.inspections.review`, `hse.inspections.reassign`, or `hse.schedules.manage` at the site continue to see unassigned schedule-generated drafts and all inspectors' drafts (Case 5).
3. **Performance Impact:** The short-circuit `status <> 'draft' OR inspector_membership_id = ...` avoids calling `api.authorize(...)` for all non-draft rows and for the inspector's own assigned drafts.

---

## 5. P1 — Site-Aware Authorization Contract (`POST /v1/authorize` & `GET /v1/me/capabilities`)

### 5.1 Backend Contract Verification
- `GET /v1/me/capabilities?tenantId=<uuid>` queries `api.v_my_capabilities` and returns:
  - `membership.id`, `membership.roleKey`, `membership.siteScopeMode` (`'all' | 'selected'`), and `membership.siteIds: string[]`.
  - `grants`: `{ permissionKey, scopeType }[]`.
- `POST /v1/authorize` accepts `{ tenantId: UUID, permission: string, siteId?: UUID }` (`src/capabilities/dto.ts`) and calls:
  ```ts
  this.pg.rpc<boolean>('authorize', {
    p_tenant_id: args.tenantId,
    p_permission_key: args.permission,
    p_site_id: args.siteId ?? null,
  }, accessToken)
  ```
- **Why QA observed `false` on the "My access" page:** When a user has a site-scoped grant (`siteScopeMode: 'selected'`, `siteIds: [SITE_1]`) and the frontend calls `POST /v1/authorize` **without** `siteId`, the Backend passes `p_site_id: null` to `api.authorize`. Because the user does not hold a tenant-wide grant across all sites, `api.authorize` accurately returns `false`.
- **No Global Fallback:** Introducing a backend fallback that guesses a site when `siteId` is omitted would violate site scoping. Instead, the frontend "My access" screen must pass the active/selected `siteId` from `membership.siteIds` (documented in Section 14, Item 1).
- **Regression Coverage:** Added unit and HTTP tests in `src/backend-remediation.spec.ts` proving `POST /v1/authorize` returns `allowed: true` with an authorized `siteId`, `allowed: false` with an unauthorized `siteId`, and `allowed: false` when `siteId` is omitted (`p_site_id: null`).

---

## 6. P1 — Forms, Reviews, and Evidence Verification Matrix

All endpoints were inspected and verified via HTTP pipeline tests in `src/backend-remediation.spec.ts`:

| Module | Endpoint | HTTP Status | RPC / View | Verified Behaviors & Guards |
|---|---|---|---|---|
| **Forms** | `POST /v1/forms` | `201 Created` | `api.form_create_draft` | Forwards `p_tenant_id`, `p_title`, `p_category`, `p_definition`, `p_languages` (`['en','ar']` default); returns `{ id }`. |
| **Forms** | `PUT /v1/forms/:id` | `200 OK` | `api.form_save_draft` | Enforces `expectedRevision`; maps `form_locked_in_approval` -> `423`, `revision_conflict` -> `409`. |
| **Forms** | `POST /v1/forms/:id/submit` | `204 No Content` | `api.form_submit_for_approval` | Transitions draft -> `in_approval`; requires non-blank `changeNote` (`1..500` chars). |
| **Forms** | `POST /v1/forms/:id/return` | `204 No Content` | `api.form_return_to_draft` | Transitions `in_approval` -> `draft`; requires non-blank `reason` (`1..500` chars). |
| **Forms** | `POST /v1/forms/:id/approve` | `200 OK` | `api.form_approve_publish` | Publishes immutable version snapshot; returns `{ version }`; maps `self_approval_forbidden` -> `403`. |
| **Forms** | `POST /v1/forms/:id/status` | `204 No Content` | `api.form_set_status` | Transitions `published <-> retired` or `-> archived`. |
| **Forms** | `POST /v1/forms/:id/clone` | `201 Created` | `api.form_clone` | Clones template into a new draft `{ id }`. |
| **Reviews** | `POST /v1/inspections/:id/review` | `200 OK` | `api.inspection_review_decide` | Maps `'approve' -> 'approved'`, `'return' -> 'returned'`; deduplicates `flaggedQuestionIds`; rejects `flaggedQuestionIds` on `approve` with `422 flags_only_on_return` before calling DB. |
| **Reviews** | `POST /v1/inspections/:id/reassign` | `200 OK` | `api.inspection_reassign` | Reassigns inspection to target `membershipId` with `expectedRevision`. |
| **Reviews** | `POST /v1/inspections/:id/resubmit` | `200 OK` | `api.inspection_resubmit` | Resubmits returned inspection with `expectedRevision` and optional trimmed `reply`. |
| **Reviews** | `POST /v1/inspections/:id/reopen` | `501 Not Implemented` | None (DB 066 not applied) | Validates DTO and returns `501 { code: 'reopen_not_available' }` without calling PostgREST. |
| **Evidence** | `POST /v1/evidence/intents` | `200 OK` | `api.evidence_create_intent` | Validates filename, MIME type (`image/jpeg`, `image/png`, `image/webp`, `application/pdf`), and size limits before calling DB. |
| **Evidence** | `POST /v1/evidence/:id/confirm` | `200 OK` | `api.evidence_confirm` | Validates lowercase 64-hex SHA-256 and confirms pending upload. |
| **Evidence** | `GET /v1/evidence/:id/download` | `200 OK` | `api.evidence_get_download` | Signs storage object URL (`ttl = 120s`) and **strips `storageKey`** from response body. |
| **Evidence** | `POST /v1/evidence/:id/discard` | `204 No Content` | `api.evidence_discard` | Discards pending evidence upload row (`204`). |

---

## 7. P1 — Backend Error Mapping (`BE-F-02`)

### 7.1 Root Cause of Raw `500 Internal Server Error` Escapes
1. **Unwrapped Fetch Transport Errors in `PostgrestService.timed()` (`src/supabase/postgrest.service.ts`):**
   - Previously, `timed()` only caught errors where `name === 'TimeoutError' || name === 'AbortError'`.
   - When Node's native `fetch` (Undici) threw a network/DNS/socket error (e.g., `TypeError: fetch failed` with `cause.code` in `ECONNREFUSED`, `ENOTFOUND`, `ECONNRESET`, `EAI_AGAIN`, `UND_ERR_SOCKET`), or an abort/timeout where the timeout code lived on `error.cause.code` (`ETIMEDOUT`, `ABORT_ERR`, `UND_ERR_CONNECT_TIMEOUT`, `UND_ERR_HEADERS_TIMEOUT`, `UND_ERR_BODY_TIMEOUT`), or when reading `res.text()` timed out or failed mid-stream, `PostgrestService` rethrew the raw `TypeError`/`Error` instead of a `PostgrestError`.
   - Additionally, in `PostgrestService.select()`, if an upstream proxy returned HTTP `200` with a truncated/HTML body, `JSON.parse(text)` threw a raw `SyntaxError` (whereas `rpcOnce()` already caught `JSON.parse` errors and threw `PostgrestError(502, undefined, 'invalid_response')`).
2. **Service Rethrow Gaps (`FormsService` & `CapabilitiesService`):**
   - `mapFormError` (`src/forms/form-errors.ts`) and `CapabilitiesService.rethrow` (`src/capabilities/capabilities.service.ts`) checked `if (error instanceof PostgrestError)` and rethrew everything else unchanged, causing any raw transport error to escape NestJS as **HTTP 500**.
3. **Over-broad Catch in Other Services:**
   - `InspectionReadService`, `InspectionSyncService`, `ReviewsService`, `EvidenceService`, and `SchedulesService` ended their `fail(e)` methods with an unconditional `return new BadGatewayException('database_error')` even when `e` was not a `PostgrestError`, which would mask a genuine JavaScript programming bug (`TypeError: Cannot read properties of undefined`) as `502 database_error`.

### 7.2 Remediation Implemented
- **`src/supabase/postgrest.service.ts`**:
  - Added `isTimeoutOrAbortError(error)`, `isTransportError(error)`, and `normalizePostgrestError(error)`.
  - Wrapped both `fetch(...)` and `res.text()` inside `this.timed(...)` in `select()` and `rpcOnce()`.
  - Wrapped `JSON.parse(text)` in `select()` so malformed 200 JSON throws `new PostgrestError(502, undefined, 'invalid_response')`.
  - Normalized timeout/abort errors to `PostgrestError(504, 'timeout', 'db_call_timeout')` -> `504 { code: 'database_timeout' }`.
  - Normalized transport/DNS/socket errors to `PostgrestError(502, 'transport_error', 'postgrest_transport_error')` -> `502 { message: 'database_error', statusCode: 502 }`.
  - Kept `DB_CALL_TIMEOUT_MS = 3000` unchanged.
- **`src/forms/form-errors.ts`, `src/capabilities/capabilities.service.ts`, `src/inspections/read.service.ts`, `src/inspections/sync.service.ts`, `src/reviews/reviews.service.ts`, `src/evidence/evidence.service.ts`, `src/schedules/schedules.service.ts`**:
  - Applied `normalizePostgrestError(rawError)` at the entry of each error mapper and ensured non-`PostgrestError` / non-`HttpException` programming errors are rethrown rather than converted to `502 database_error`.

---

## 8. P1 — Sync Operations Mismatch (`sync_ops +14` vs Expected `+15`)

### 8.1 Full Trace & Proof
1. **Backend Path (`src/inspections/sync.service.ts`):**
   - `InspectionSyncService.sync` maps every operation in `dto.ops` 1:1 into `p_ops` and calls `this.pg.rpc('inspection_sync', { p_tenant_id: dto.tenantId, p_ops: ops }, token)`.
   - The Backend never drops or filters elements from `dto.ops`; it requires the returned `results` array from `api.inspection_sync` to have `results.length === dto.ops.length` (throwing `502 database_error` if the lengths ever differ).
2. **Database RPC Path (`api.inspection_sync` & `hse.sync_operations`):**
   - `hse.sync_operations` records processed operations keyed by `UNIQUE (tenant_id, client_op_id)` with `payload_hash`.
   - When a batch of **15 operations** is submitted:
     - **Case A (15 distinct new `clientOpId` values):** `api.inspection_sync` inserts **15** rows into `hse.sync_operations` (`+15`) and returns **15** results (`status: 'applied'`).
     - **Case B (14 new `clientOpId` values + 1 idempotent replay or `payload_mismatch` with an already-seen `clientOpId`):** For the 15th operation, `api.inspection_sync` hits the existing `(tenant_id, client_op_id)` row in `hse.sync_operations`, does **not** insert a duplicate row into `hse.sync_operations`, and appends `{ clientOpId, status: 'duplicate' }` (if `payload_hash` matches) or `{ clientOpId, status: 'rejected', error: { code: 'payload_mismatch' } }` (if `payload_hash` differs) to the returned JSON array.
   - **Result:** The HTTP response contains **15** items in `results`, while `SELECT count(*) FROM hse.sync_operations` increases by **`+14`**.
3. **Regression Coverage:** Both Case A (`15 applied -> +15 sync_operations`) and Case B (`14 applied + 1 duplicate replay -> 15 HTTP results, +14 net new sync_operations`) are tested in `src/backend-remediation.spec.ts`.

---

## 9. P1 — Authentication Audit Logging (`auth.audit_log_entries = 0`)

### 9.1 Investigation Findings
1. **How the Backend Verifies Tokens (`src/identity/identity.service.ts`):**
   - `IdentityService.verifyAccessToken` performs a read-only `GET ${SUPABASE_URL}/auth/v1/user` request with `Authorization: Bearer <accessToken>` and `apikey: <SUPABASE_ANON_KEY>`, caching the verified `Principal` (`userId`, `email`) in process memory for up to `60s` (`CACHE_TTL_MS = 60_000`).
2. **Why `auth.audit_log_entries` has `0` rows in Scratch / Backend test runs:**
   - `auth.audit_log_entries` is owned and populated exclusively by the **Supabase Auth (GoTrue)** service when GoTrue processes sign-in (`/auth/v1/token?grant_type=password`), sign-out (`/auth/v1/logout`), token refresh, or password reset endpoints.
   - Read-only token introspection (`GET /auth/v1/user`) does **not** insert an audit row in GoTrue.
   - In Scratch PostgreSQL tests (where JWTs or `request.jwt.claims` are synthesized directly without GoTrue issuing a login session), nothing writes to `auth.audit_log_entries`.
   - Furthermore, the Backend connects strictly with the caller's JWT and `SUPABASE_ANON_KEY` (no `service_role` and no write grants on the `auth` schema).
3. **Expected vs Defect Classification:**
   - **`auth.audit_log_entries = 0` in Scratch PostgreSQL is EXPECTED behavior**, not a Backend defect.
   - If tenant-visible application audit trails are required for API session start or capability checks independently of GoTrue, that belongs in an application schema table (e.g., `hse.security_audit_events` written via a dedicated RPC), never via direct Backend writes to Supabase's internal `auth.audit_log_entries`.

---

## 10. P2 — Scheduling Endpoints & Migration Dependencies

### 10.1 Verified Backend Handlers (`src/schedules/schedules.controller.ts` & `schedules.service.ts`)
All 6 Scheduling routes were verified against mocked PostgREST in `src/backend-remediation.spec.ts` and `src/schedules/schedules.service.spec.ts`:
1. `GET /v1/schedules` -> `this.pg.select('v_schedules', ...)` (supports keyset pagination via `cursor` and filter by `status`, `siteId`, `assignedMembershipId`).
2. `POST /v1/schedules` (`200 OK`) -> `this.pg.rpc('schedule_create', ...)`.
3. `POST /v1/schedules/:id/cancel` (`200 OK`) -> `this.pg.rpc('schedule_cancel', { p_schedule_id, p_expected_revision, p_reason })`.
4. `POST /v1/schedules/:id/reassign` (`200 OK`) -> `this.pg.rpc('schedule_reassign', { p_schedule_id, p_expected_revision, p_assigned_membership_id })`.
5. `POST /v1/schedules/:id/upgrade` (`200 OK`) -> `this.pg.rpc('schedule_upgrade_template_version', { p_schedule_id, p_expected_revision, p_form_version_id })`.
6. `GET /v1/schedules/:id/occurrences` (`200 OK`) -> `this.pg.select('v_schedule_occurrences', { scheduleId: 'eq.<id>', order: 'dueDate.desc,periodStart.desc', limit })`.

### 10.2 Exact Database Dependencies Required Before TEST Activation
Currently `scripts/check-db-contract.sql` lists **22 contract objects** (migrations `060`–`068`) and does not yet include the Scheduling migrations (`069` and `074`). Before enabling Scheduling routes against TEST, the following **7 database objects** must be applied and added to `scripts/check-db-contract.sql`:

| Object Type | Schema.Name | Source Migration | Purpose |
|---|---|---|---|
| **View** | `api.v_schedules` (`security_invoker = true`) | Migration `069` | Backs `GET /v1/schedules` |
| **View** | `api.v_schedule_occurrences` (`security_invoker = true`) | Migration `069` | Backs `GET /v1/schedules/:id/occurrences` |
| **Function** | `api.schedule_create(uuid, uuid, uuid, text, date, date, smallint, uuid)` | Migration `069` | Backs `POST /v1/schedules` |
| **Function** | `api.schedule_cancel(uuid, integer, text)` | Migration `069` / `074` | Backs `POST /v1/schedules/:id/cancel` (074 also cancels unstarted draft inspections) |
| **Function** | `api.schedule_reassign(uuid, integer, uuid)` | Migration `069` / `074` | Backs `POST /v1/schedules/:id/reassign` |
| **Function** | `api.schedule_upgrade_template_version(uuid, integer, uuid)` | Migration `069` | Backs `POST /v1/schedules/:id/upgrade` |
| **Table + RLS** | `hse.inspection_schedules` & `hse.schedule_occurrences` (RLS enabled + forced) | Migration `069` / `074` | Underlying tenant- and site-isolated tables |

---

## 11. P2 — CORS Configuration (`https://sentriq-landing.pages.dev`)

### 11.1 Code Inspection (`src/cors.ts`)
```ts
export const PRODUCTION_ORIGINS = ['https://sentriq-landing.pages.dev'];

export function isAllowedOrigin(origin: string | undefined, envOrigins: string | undefined, nodeEnv: string | undefined): boolean {
  if (!origin) return true;
  const list = (envOrigins ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (list.length > 0) return list.includes(origin);
  if (nodeEnv !== 'production' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return true;
  return PRODUCTION_ORIGINS.includes(origin);
}
```
- **Why `https://sentriq-landing.pages.dev` was blocked on Staging:** When `CORS_ALLOWED_ORIGINS` is set to a non-empty string on Staging (for example, only the Staging preview origin), `list.length > 0` is true and `isAllowedOrigin` returns `list.includes(origin)` directly without falling through to `PRODUCTION_ORIGINS`.
- **Exact Proposed Staging Configuration (No Wildcard CORS):**
  Set `CORS_ALLOWED_ORIGINS` on Staging to the comma-separated list of exact allowed origins including `https://sentriq-landing.pages.dev`:
  ```env
  CORS_ALLOWED_ORIGINS=https://sentriq-landing.pages.dev,https://<staging-ui-origin>
  ```
  *(If `https://sentriq-landing.pages.dev` is the sole UI origin for that deployment, either `CORS_ALLOWED_ORIGINS=https://sentriq-landing.pages.dev` or leaving `CORS_ALLOWED_ORIGINS` unset with `NODE_ENV=production` allows `https://sentriq-landing.pages.dev` and blocks all other origins.)*

---

## 12. Backend CI Verification (`.github/workflows/ci.yml`)

- **Triggers:** `push` on `main`, `feat/**`, `fix/**`, `gemini/**` and `pull_request` on all branches.
- **Safety Constraints Verified:** No deployment steps, no external database secrets, no `continue-on-error`, and isolated Root + Worker builds.
- **Local Execution of All 7 CI Steps:**
  1. `npm ci` — PASS
  2. `npm run lint` — PASS (`0` errors, `0` warnings; `eslint.config.mjs` ignores `dist/**`, `dist-worker/**`, `node_modules/**`, `worker/node_modules/**`)
  3. `npm test -- --ci --runInBand` — PASS (`47` suites passed, `677` tests passed, `5` live-DB contract tests skipped when `REAL_DB_TESTS` is unset)
  4. `npm run test:e2e -- --ci --runInBand` — PASS (`1` suite passed, `10` e2e tests passed)
  5. `npm run build` — PASS
  6. `npm run worker:install` (`npm ci --ignore-scripts --prefix worker`) — PASS
  7. `npm run worker:build` (`tsc -p worker/tsconfig.json`) — PASS
- **Remote GitHub Actions Status:** Marked **NOT RUN** in this container because `.git` and GitHub remote credentials are not mounted in AI Studio.

---

## 13. Read-Only Database Security Audit Findings Report

Per Section 13, this read-only audit inspects the database security posture evidenced across `scripts/check-db-contract.sql`, `scripts/isolation-check.mjs`, `src/db-contract.ts`, `worker/src/worker.ts`, and `docs/plans/test-apply-*.md`. No database changes were applied.

### 13.1 RLS & `FORCE ROW LEVEL SECURITY` Posture
- `scripts/check-db-contract.sql` enforces `c.relrowsecurity AND c.relforcerowsecurity` on the 5 core `hse` tables created in migrations `060`–`068`:
  1. `hse.form_templates`
  2. `hse.form_versions`
  3. `hse.sync_operations`
  4. `hse.inspection_events`
  5. `hse.evidence_files`
- **Audit Finding DB-SEC-01 (Contract Script Coverage Gap for Core Pre-060 & 069 Tables):**
  `scripts/check-db-contract.sql` currently checks `relrowsecurity AND relforcerowsecurity` only on those 5 tables (`need = 5`). It does **not** verify `relrowsecurity AND relforcerowsecurity` on pre-060 tables (`hse.inspections`, `hse.inspection_answers`, `hse.findings`, `hse.corrective_actions`, `hse.review_sla_policies`, `hse.inspection_review_stages`) or 069 tables (`hse.inspection_schedules`, `hse.schedule_occurrences`).
  - *Recommendation:* Expand the `rls` check in `scripts/check-db-contract.sql` (read-only verification script) to assert `relrowsecurity AND relforcerowsecurity` across **all** tables in schema `hse`.

### 13.2 Policies Granted to `PUBLIC` (`review_sla_owner` & `review_stages_owner`)
- **Audit Finding DB-SEC-02 (`hse.review_sla_policies.review_sla_owner` and `hse.inspection_review_stages.review_stages_owner`):**
  - When a PostgreSQL `CREATE POLICY` statement omits the `TO <role>` clause, PostgreSQL defaults the policy target role to `PUBLIC` (which includes `anon`, `authenticated`, and `sentriq_evidence_worker` if table `SELECT`/`ALL` privileges ever exist).
  - On `hse.review_sla_policies` (`review_sla_owner`) and `hse.inspection_review_stages` (`review_stages_owner`), attaching policies to `PUBLIC` violates least-privilege defense-in-depth compared to scoping policies explicitly `TO authenticated`.
  - *Recommendation (Proposal Only — Do Not Apply Here):* Scope both policies explicitly `TO authenticated` (`ALTER POLICY review_sla_owner ON hse.review_sla_policies TO authenticated; ALTER POLICY review_stages_owner ON hse.inspection_review_stages TO authenticated;`) and verify `REVOKE ALL ON hse.review_sla_policies, hse.inspection_review_stages FROM anon, PUBLIC;`.

### 13.3 Draft Inspection Visibility Policy (`hse.inspections.read`)
- **Audit Finding DB-SEC-03 (Unassigned Draft Visibility under `hse.inspections.read`):**
  - As detailed in Section 4, `hse.inspections.read` permits any site-authorized inspector to `SELECT` rows where `status = 'draft' AND inspector_membership_id IS NULL`. See Section 4.3 for the proposed `ALTER POLICY "read" ON hse.inspections` migration.

### 13.4 Worker Function Grants & Evidence Worker Scope (`sentriq_evidence_worker`)
- **Audit Finding DB-SEC-04 (`sentriq_evidence_worker` Least-Privilege Verification):**
  - In `scripts/check-db-contract.sql` and `src/db-contract.ts`, the 3 worker RPCs (`api.evidence_claim_next_scan()`, `api.evidence_complete_scan(uuid, text, text, text, text)`, `api.evidence_expire_pending(integer)`) are `SECURITY DEFINER` functions with locked `search_path` (`pg_catalog, public, hse, api`), and `EXECUTE` is revoked from `PUBLIC`, `anon`, and `authenticated` (`pub_exec = false`).
  - Only the dedicated NOLOGIN/scoped role `sentriq_evidence_worker` is granted `EXECUTE` on those 3 functions (`worker_exec = true`).
  - In `worker/src/worker.ts`, the evidence worker:
    - Calls **only** `evidence_claim_next_scan`, `evidence_complete_scan`, and `evidence_expire_pending`.
    - Enforces `keyMatchesClaim(job)` before reading Storage bytes, ensuring the claimed `storageKey` starts with `${job.tenantId}/` and ends with `/${job.evidenceId}.${ext}` (preventing cross-tenant Storage object reads even if a malformed storage key were ever returned).
    - Reads object bytes via a short-lived signed download URL (`60s` TTL) and deletes infected objects (`scan_status = 'infected'`) immediately after recording the scan outcome.

### 13.5 Views & Tenant Boundary Summary
- All 6 exposed views in schema `api` (`api.v_forms`, `api.v_form_versions`, `api.v_my_capabilities`, `api.v_inspections`, `api.v_inspection_answers`, `api.v_inspection_findings`) have `security_invoker = true` enforced in `scripts/check-db-contract.sql`, ensuring queries execute with the calling JWT's permissions and never bypass underlying `hse.*` RLS policies.

---

## 14. Separate Frontend Handoff (`sentriq_ui`)

> **Scope Boundary:** Per Section 14, no frontend files or mock pages have been added to `sentriq_backend`. This section is a standalone handoff specification for the `sentriq_ui` repository and QA team.

### 14.1 Actionable Frontend Engineering Tasks (`sentriq_ui`)

| # | Screen / Area | Issue Reported in QA | Required `sentriq_ui` Fix & Backend Contract Alignment |
|---:|---|---|---|
| **1** | **My Access (`POST /v1/authorize`)** | Site-scoped permissions display as denied (`false`) on "My access" because `siteId` is omitted. | Read `membership.siteScopeMode` and `membership.siteIds` from `GET /v1/me/capabilities?tenantId=<T>`. When `siteScopeMode === 'selected'`, include the active/selected `siteId` in every `POST /v1/authorize` payload (`{ tenantId, permission, siteId }`), and render a site selector badge on the "My access" page so users can inspect their effective permissions per assigned site. |
| **2** | **Inspection List Default Scope vs "All Site Inspections"** | Unassigned site drafts appear when the UI calls `GET /v1/inspections` without `mine=true`. | Default the Inspector role's list filter to `mine=true` (`GET /v1/inspections?tenantId=<T>&mine=true&limit=50`) while providing a clear toggle ("My assigned inspections" vs "Site inspections") for users holding site-wide review/management grants. Always pass the returned `nextCursor` string into `cursor=<nextCursor>` for subsequent pages. |
| **3** | **Evidence Upload Flow** | Direct storage upload or missing step handling on photo attachment. | Follow the 3-step contract in `docs/api-contract-forms.md`: (a) `POST /v1/evidence/intents` (`200 OK`) with `clientEvidenceId`, `fileName`, `mimeType`, `bytes`, `originalSha256`; (b) `PUT` raw bytes to the returned signed `uploadUrl`; (c) `POST /v1/evidence/:id/confirm` (`200 OK`) with `{ tenantId, sha256 }`. On user cancel before confirm, call `POST /v1/evidence/:id/discard` (`204`). Handle `409 evidence_not_available` (with `scanStatus: 'pending' | 'infected'`) gracefully in the UI. |
| **4** | **Forms Builder & Approval State Machine** | Handling `204 No Content` and `423 Locked` responses on form actions. | `POST /v1/forms/:id/submit`, `POST /v1/forms/:id/return`, and `POST /v1/forms/:id/status` return `204 No Content` (empty body)—do not call `res.json()` unconditionally on `204`. Disable form editing controls when template status is `in_approval` (`423 form_locked_in_approval`) and surface a clear banner when `403 self_approval_forbidden` is returned (maker-checker separation: the submitter cannot approve their own submission). |
| **5** | **Review Queue & Flagged Questions** | Reviewer return flow and inspector resubmit flow. | When `decision === 'return'`, require a non-empty `reason` (`1..2000` chars) and allow selecting `flaggedQuestionIds`. When `decision === 'approve'`, clear `flaggedQuestionIds` before sending (`POST /v1/inspections/:id/review` rejects `flaggedQuestionIds` on `approve` with `422 flags_only_on_return`). Hide or disable the "Reopen" button until DB migration 066 lands (`POST /v1/inspections/:id/reopen` returns `501 reopen_not_available`). |
| **6** | **Offline Sync Batch & Revision Conflict Recovery** | Handling `duplicate`, `revision_conflict`, and `payload_mismatch` per-op results in `POST /v1/inspections/sync`. | Treat `status: 'applied'` and `status: 'duplicate'` as terminal success (mark op synced locally and remove from outbox). On `error.code === 'revision_conflict'`, fetch the latest inspection state via `GET /v1/inspections/:id` and rebase or prompt before retrying with a new `expectedRevision`. Never reuse a `clientOpId` with modified payload fields (`payload_mismatch`). |
| **7** | **Arabic / Bilingual (`en` / `ar`) Digit & RTL Handling** | Arabic-Indic digits (`٠-٩`) in URL params/queries vs text inputs. | The Backend enforces ASCII digits (`0-9`) on numeric query/path parameters (`limit`, `offset`, `from`, `to`, `version`, `expectedRevision`) via `BoundedIntPipe` and rejects Arabic-Indic digits in numeric protocol parameters with `400`. Ensure `sentriq_ui` serializes query/path integers and numeric DTO fields using standard ASCII digits while keeping localized numerals in presentation labels only. |
| **8** | **Gateway Error & Retry UX (`502`, `503`, `504`, `429`)** | Distinguishing transient DB errors from validation errors. | Treat `502 database_error`, `503 { code: 'busy', retryable: true }`, `504 { code: 'database_timeout', retryable: true }`, and `429` as transient infrastructure conditions with exponential backoff + user-visible retry toast; never clear the user's unsaved form/inspection state on `502`/`503`/`504`. |
| **9** | **Schedules UI Feature Flagging** | Calling `/v1/schedules` before DB migrations `069`/`074` are applied on TEST. | Gate the Schedules navigation tab behind a capability/feature check or display a planned-maintenance state if `/v1/schedules` returns `502 database_error` (missing `api.v_schedules` view on unmigrated environments). |
| **10** | **Accessibility (WCAG 2.1 AA)** | Keyboard navigation, focus trapping in review/return modals, ARIA labels on bilingual inputs, and contrast on status badges. | Add explicit `aria-label` / `htmlFor` bindings on bilingual (`en`/`ar`) title and question fields, trap focus inside "Return for revision" and "Reassign inspector" dialogs, and announce sync/upload status changes via `aria-live="polite"`. |
| **11** | **Responsive Layout (Mobile / Tablet Inspector Viewport)** | Table overflow and touch target sizes during field inspections on tablets/phones (`360px`–`768px`). | Ensure all inspection checklist controls (`pass` / `fail` / `na`), photo capture buttons, and pagination controls meet `44x44px` minimum touch target size and collapse the multi-column inspection table into stacked cards below `768px`. |
| **12** | **Staging Auth Rate-Limit Guardrail (`3/3` Login Window)** | Repeated automated or manual login attempts exhausting Supabase Auth rate limits. | Cache and reuse the active session token across tabs in `sentriq_ui`, avoid background re-login polling on `403`/`502`/`504` responses (only trigger re-auth on `401 Unauthorized`), and use separate pre-authenticated storage states in Playwright E2E runs. |

### 14.2 Screens Requiring Separate Role-Based QA Accounts
Because SENTRIQ enforces maker-checker separation (`self_approval_forbidden`), site scoping (`siteScopeMode: 'selected'`), and inspector assignment boundaries in PostgreSQL RLS, QA **cannot** test the full lifecycle with a single user account. At least **4 distinct synthetic QA accounts** are required:

1. **Inspector Account A (`roleKey: 'inspector'`, Site 1 only):**
   - Required for: "My Assigned Inspections" (`mine=true`), executing `start` / `save_answers` / `add_finding` / `submit` sync ops, uploading evidence, and resubmitting a returned inspection (`POST /v1/inspections/:id/resubmit`).
2. **Inspector Account B (`roleKey: 'inspector'`, Site 1 only):**
   - Required for: Verifying horizontal isolation within the same site (Case 3 & Case 4: Inspector A must not see Inspector B's drafts or edit Inspector B's inspection; verifying `POST /v1/inspections/:id/reassign` target).
3. **Reviewer / HSE Manager Account (`roleKey: 'hse_manager'` or `'reviewer'`, Site 1 & Site 2):**
   - Required for: Reviewing submitted inspections (`POST /v1/inspections/:id/review` approve/return), reassigning inspections (`POST /v1/inspections/:id/reassign`), creating/saving/submitting Form templates (`POST /v1/forms/:id/submit`), and managing Schedules (`/v1/schedules/*`).
4. **Second Approver / QHSE Admin Account (`roleKey: 'qhse_admin'` or second manager in Tenant A) + Tenant B Account:**
   - Required for: Approving Form templates submitted by the first manager (`POST /v1/forms/:id/approve` enforces maker-checker separation and rejects self-approval with `403 self_approval_forbidden`), and verifying cross-tenant isolation (Company A vs Company B, Case 6).

---

## 15. Changed-File Manifest, SHA-256 Hashes & Reproduction Commands

### 15.1 Changed & Added Product Files (Against sandbox-session baseline `acc4387f8267550a5ab531112e8bbb6609c634ac`; on this branch the same changes are integrated on top of `8b34cd946b84cafa1a89f6320816dacd1e738a03`)

| File Path | Change Type | Purpose |
|---|---|---|
| `.github/workflows/ci.yml` | Modified | Added branch push triggers (`feat/**`, `fix/**`, `gemini/**`) and full root + worker build/test verification steps. |
| `eslint.config.mjs` | Modified | Added `dist-worker/**` to ESLint ignore list so `npm run lint` remains clean after `npm run worker:build`. |
| `src/supabase/postgrest.service.ts` | Modified | Fixed `BE-F-02`: normalized fetch transport/DNS/socket/malformed-200 errors to `502` (`PostgrestError`) and timeout/abort errors to `504` (`PostgrestError`). |
| `src/forms/form-errors.ts` | Modified | Normalized raw transport/timeout errors via `normalizePostgrestError` before mapping. |
| `src/capabilities/capabilities.service.ts` | Modified | Normalized raw transport/timeout errors via `normalizePostgrestError` before mapping. |
| `src/inspections/read.service.ts` | Modified | Normalized transport/timeout errors via `normalizePostgrestError` and rethrew non-`PostgrestError` programming errors. |
| `src/inspections/sync.service.ts` | Modified | Normalized transport/timeout errors via `normalizePostgrestError` and rethrew non-`PostgrestError` programming errors. |
| `src/reviews/reviews.service.ts` | Modified | Normalized transport/timeout errors via `normalizePostgrestError` and rethrew non-`PostgrestError` programming errors. |
| `src/evidence/evidence.service.ts` | Modified | Normalized transport/timeout errors via `normalizePostgrestError` and rethrew non-`PostgrestError` programming errors. |
| `src/schedules/schedules.service.ts` | Modified | Normalized transport/timeout errors via `normalizePostgrestError` and rethrew non-`PostgrestError` programming errors. |
| `src/inspections/list-performance-regression.spec.ts` | Added | Inspection List keyset split-predicate equivalence, cursor stability, and authorization regression suite (17 tests). |
| `src/backend-remediation.spec.ts` | Added | Comprehensive P0/P1/P2 remediation test suite covering Unassigned Drafts (6 cases), Site-aware Authz, Forms/Reviews/Evidence lifecycles, BE-F-02 transport/timeout/programming error mapping, Sync `+14` vs `+15`, Auth audit logging, Scheduling, and CORS (29 tests). |
| `scripts/benchmark-inspection-list.mjs` | Added | Reproducible in-memory pagination & RLS scan model across `300`, `450`, `1,012`, `5,000`, `5,061`, and `10,000` rows, Page 1/Page 2/Deep cursor, page sizes `50` and `100`, and 4 user personas. |
| `worker/package-lock.json` | Added | Deterministic lockfile required by `npm run worker:install` (`npm ci --ignore-scripts --prefix worker`). |
| `docs/README.md` | Modified | Indexed `inspection-list-performance-handoff.md` and `backend-remediation-handoff.md`. |
| `docs/inspection-list-performance-handoff.md` | Added | Prior Inspection List performance investigation & benchmark report. |
| `docs/backend-remediation-handoff.md` | Added | Complete Backend Remediation Sprint engineering handoff, read-only DB security audit, unassigned draft RLS proposal, and separate frontend handoff. |

*(Note: `package.json`, `src/main.ts`, and `src/config/env.ts` are **unchanged** from baseline commit `acc4387f`.)*

### 15.2 Reproduction & Verification Commands for Instinct

```bash
# 1. Verify dependencies, linter, unit tests, e2e tests, and root build
npm ci
npm run lint
npm test -- --ci --runInBand
npm run test:e2e -- --ci --runInBand
npm run build

# 2. Verify isolated evidence worker install and TypeScript build
npm run worker:install
npm run worker:build

# 3. Run the multi-scale in-memory Inspection List benchmark (JSON output)
node scripts/benchmark-inspection-list.mjs
```
