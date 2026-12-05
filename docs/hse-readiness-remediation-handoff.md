# SENTRIQ Backend — HSE Readiness Remediation Handoff (Isolated Sandbox)

**Date**: 4 December 2026  
**Target Sandbox Repository**: `sentriq_backend_gemini_sandbox`  
**Target Sandbox Branch**: `aragon/backend-hse-readiness`  
**Reference Original Backend (`elmasry-platform/sentriq_backend` `main`)**: `54aa6a014cc3abd1f94015a4c4327867e18c48b3`  
**Reference Database Repository (`elmasry-platform/sentriq` `main`)**: Migrations through `202611250101` and `202612040002`  
**Reference Frontend Repository**: `elmasry-platform/sentriq_ui` (`handover/ui-state-2026-12-03`; note: `elmasry-platform/sentriq_ui_prod` branch `feat/production-hse-module` is private and returns HTTP 404 to unauthenticated container requests)

---

## 1. Baseline Comparison Against `elmasry-platform/sentriq_backend` `main` (`54aa6a014cc3abd1f94015a4c4327867e18c48b3`)

### 1.1 Commit Lineage on Original Backend `main`
| Commit | PR / Origin | Summary | Status in Sandbox |
|---|---|---|---|
| `acc4387f8267550a5ab531112e8bbb6609c634ac` | K Baseline (`feat/inspections-keyset-split-predicate`) | Keyset split-predicate pagination, forms, sync, reviews, evidence, schedules, worker | Present |
| `28814804df05810e7c771335564fb409b7dfea3d` | PR #12 (Gemini Backend Remediation Sprint) | Site-aware `can_list_inspections`, BE-F-02 `40001`/`P0409` conflict precedence, structured 401/403 audit log, `CORS_ALLOWED_ORIGINS`, regression suites, 10th e2e rate-limit test | Synced to exact `main` blob hashes |
| `54aa6a014cc3abd1f94015a4c4327867e18c48b3` | PR #13 (`Forms: edit a published form in place on staging (DB 202612040001)`) | Added `scripts/forms-published-edit-live-check.mjs` and documented published form edit-in-place in `docs/api-contract-forms.md` | Synced to exact `main` blob hashes |

### 1.2 Baseline Sync Performed Before Remediation
Before implementing any new changes, all files from `elmasry-platform/sentriq_backend` commit `54aa6a014cc3abd1f94015a4c4327867e18c48b3` that were missing or diverged in the container workspace (`.env.example`, `.github/workflows/ci.yml`, `docs/api-contract-forms.md`, `docs/first-test-run.md`, `docs/plans/test-apply-060-067.md`, `docs/plans/test-apply-068-evidence.md`, `docs/real-db-route-test-plan.md`, `docs/backend-remediation-handoff.md`, `docs/inspection-list-performance-handoff.md`, `package-lock.json`, `scripts/forms-published-edit-live-check.mjs`, `scripts/post-apply-live-check.mjs`, `src/common/db-detail.ts`, `src/evidence/evidence.service.spec.ts`, `src/main.ts`, `src/reviews/reviews.service.ts`, `test/app.e2e-spec.ts`, `worker/src/run.ts`, `worker/src/storage.ts`) were synchronized to match `54aa6a014cc3abd1f94015a4c4327867e18c48b3` byte-for-byte. No PR #12 work was duplicated.

### 1.3 Remaining Genuine Backend Gaps Identified After `54aa6a014cc3abd1f94015a4c4327867e18c48b3`
1. **Unmapped `evidence_object_changed` Error (`DB 084` / `DB 090`)**:
   - Migration `202611250084_hse_evidence_scan_worker.sql` (line 192, applied on TEST) and `202611250090_hse_evidence_limits_and_clocks.sql` (line 173) added `raise exception 'evidence_object_changed' using errcode = '22023'` to `api.evidence_confirm` when `sr.object_id is distinct from o.id or sr.object_etag is distinct from (o.metadata ->> 'eTag')`.
   - `EVIDENCE_ERROR_STATUS` in `src/evidence/evidence.service.ts` did not include `evidence_object_changed`, causing `POST /v1/evidence/:id/confirm` to fall through to `502 BadGatewayException('database_error')` instead of `409 ConflictException({ code: 'evidence_object_changed' })`.
2. **Missing `GET /v1/evidence/:id` Route for `api.evidence_get_status` (`DB 084`)**:
   - Migration `084` (applied on TEST) created `api.evidence_get_status(p_tenant_id uuid, p_evidence_id uuid)` for uploader scan-status polling (`not_scanned`, `clean`, `rejected`), and the frontend client (`lib/server/client.ts` line 97) calls `GET /v1/evidence/:id`, but `EvidenceController` and `EvidenceService` had no `GET /v1/evidence/:id` handler.
3. **Unmapped `schedule_start_too_far` and `schedule_end_too_far` Errors (`DB 088`)**:
   - Migration `202611250088_hse_schedule_hardening.sql` (lines 107–108) added `raise exception 'schedule_start_too_far' using errcode = '22023'` (`p_start_date > today + 730`) and `raise exception 'schedule_end_too_far' using errcode = '22023'` (`p_end_date > p_start_date + 7300`) to `api.schedule_create`.
   - `UNPROCESSABLE` in `src/schedules/schedules.service.ts` omitted both names, causing `POST /v1/schedules` to return `502 BadGatewayException('database_error')` instead of `422 UnprocessableEntityException({ code })`.
4. **Incomplete Database Contract Verification (`src/db-contract.ts` & `scripts/check-db-contract.sql`)**:
   - `scripts/check-db-contract.sql` checked only 27 objects and omitted 11 backend dependencies already in `src/db-contract.ts` (`can_list_inspections`, `v_inspections`, `v_inspection_reviews`, `v_findings`, `v_review_queue`, `v_inspection_history`, `inspection_reassign`, `evidence_discard`, `evidence_usage`, `evidence_get_pending`, `schedule_upgrade`), plus `evidence_get_status` and all 6 `evidence_worker_*` RPCs called by `worker/src/run.ts`.
   - Neither `src/db-contract.ts` nor `scripts/check-db-contract.sql` verified argument signatures, `security_invoker`/`security_definer` settings, role grants, or the 7-tier verification classification.

---

## 2. Production Frontend Integration Audit (`sentriq_ui` / `sentriq_ui_prod` vs Backend)

> **Repository Access Note**: `elmasry-platform/sentriq_ui_prod` (`feat/production-hse-module`) is a private repository not reachable via unauthenticated GitHub REST calls from the isolated sandbox. We inspected the public frontend repository `elmasry-platform/sentriq_ui` on branch `handover/ui-state-2026-12-03` (`lib/server/client.ts`, `lib/server/contract-types.ts`, `lib/forms/backend-forms.ts`, `lib/inspections/server-contract.ts`, `lib/inspections/sync-contract.ts`, `lib/inspections/evidence.ts`, `lib/schedules/model.ts`, `components/portal/forms-real.tsx`, `components/portal/capabilities.tsx`) alongside the SQL migrations in `elmasry-platform/sentriq`.

### 2.1 End-to-End Workflow Contract Matrix
| Workflow | Frontend Client Call (`lib/server/client.ts`) | Backend Route & DTO | Database Target | Contract Alignment & Findings |
|---|---|---|---|---|
| **1. Forms Library** | `listForms(tenantId)` -> `GET /v1/forms?tenantId=` | `GET /v1/forms` (`ListFormsQuery`: `tenantId`, `limit<=200`, `offset<=100000`) | `api.v_forms` | Aligned. Returns array ordered by `updatedAt desc, id desc`. Unknown query params return `400`. |
| **2. Form Builder & Validation** | `validateForm(body)` -> `POST /v1/forms/validate` | `POST /v1/forms/validate` (`ValidateFormDto`: `tenantId`, `title`, `languages`, `definition`) | `api.form_validate` | Aligned. Always returns `200 { valid: boolean, errors: unknown[] }`; empty form returns `valid: false` with `no_answerable_question`. |
| **3. Form Create, Edit, Versioning & Published Edit-in-Place** | `createForm`, `saveForm`, `submitForm`, `returnForm`, `approveForm`, `setFormStatus`, `cloneForm`, `formVersions`, `formVersion`, `compareForm` | `POST /v1/forms`, `PUT /v1/forms/:id`, `POST /v1/forms/:id/{submit,return,approve,status,clone}`, `GET /v1/forms/:id/{versions,versions/:version,compare}` | `api.form_*`, `api.v_form_versions` (`058`–`060`, `071`, `077`, `202612040001`, `202612040002`) | **Frontend Mismatch FE-M-01 & FE-M-03** (see Section 2.2 below): UI `allowedActions` must allow `edit` when `status === 'published'` (DB `202612040001`), and `PUT /v1/forms/:id` must not send `tenantId` in the body. |
| **4. Inspection Register & Details** | `listInspections(tenantId, opts)`, `getInspection(id)` | `GET /v1/inspections` (`ListInspectionsQuery`: `tenantId`, `siteId?`, `status?`, `mine?`, `cursor?`, `limit?`, `offset?`), `GET /v1/inspections/:id` | `api.v_inspections` | Aligned on wire format and `X-Next-Cursor` header (`Access-Control-Expose-Headers: X-Next-Cursor`). See Section 3 for P0 RLS draft visibility. |
| **5. Inspection Synchronization** | `syncInspections({ tenantId, ops })` -> `POST /v1/inspections/sync` | `POST /v1/inspections/sync` (`SyncBatchDto`: `tenantId`, `ops[1..100]`, max 900 KB) | `api.inspection_sync(p_ops)` (`061`, `067`, `072`–`076`, `087`) | Aligned. `toDbOp` normalizes flat and `payload`-nested fields, enforces NFC title `1..300` code points, checks `clientOpId` uniqueness per batch, and returns HTTP `200 { results: [...] }`. |
| **6. Draft & Submission** | `start`, `answers`, `submit` ops in `POST /v1/inspections/sync` | `InspectionsService.sync` | `api.inspection_sync` | Aligned. `start` requires `hse.forms.read` (tenant) + `hse.inspections.read` & `hse.inspections.create` (site). Missing `forms.read` or `inspections.read` returns op reason `template_version_retired_or_missing`. |
| **7. Review Stages & Approvals** | `reviewQueue`, `inspectionReviews`, `reviewDecide` (`POST /v1/inspections/:id/review`) | `GET /v1/inspections/review-queue`, `GET /v1/inspections/:id/reviews`, `POST /v1/inspections/:id/review` (`ReviewDecisionDto`) | `api.v_review_queue` (`070`), `api.v_inspection_reviews`, `api.inspection_review_decide` (`062`/`079`) | Aligned. Self-review returns `403 self_review_not_allowed` or `403 review_not_independent` (`079`). |
| **8. Return & Resubmission** | `reviewDecide` (`decision: 'return'`), `resubmitInspection` (`POST /v1/inspections/:id/resubmit`) | `POST /v1/inspections/:id/review`, `POST /v1/inspections/:id/resubmit` (`ResubmitDto`) | `api.inspection_review_decide`, `api.inspection_resubmit` (`062`, `075`, `076`) | Aligned. DB `076` structured JSON details on `422 resubmit_no_real_change`, `evidence_ref_invalid`, and `evidence_ref_duplicate` are parsed via `parseDbDetail`. |
| **9. Reassignment & Reopen** | `reassignInspection` (`POST /v1/inspections/:id/reassign`), `reopenInspection` (`POST /v1/inspections/:id/reopen`) | `POST /v1/inspections/:id/reassign` (`ReassignDto`), `POST /v1/inspections/:id/reopen` (`ReopenDto`) | `api.inspection_reassign` (`062`); reopen has no DB RPC | Aligned. `reopen` intentionally returns `501 { code: 'reopen_not_available' }` without calling PostgREST. `reassign` requires `membershipId` (not `userId`). |
| **10. Findings & History** | `inspectionFindings` (`GET /v1/inspections/:id/findings`), `inspectionHistory` (`GET /v1/inspections/:id/history`) | `GET /v1/inspections/:id/findings`, `GET /v1/inspections/:id/history` | `api.v_findings`, `api.v_inspection_history` (`062`) | Aligned. Note: inspectors without `hse.findings.read` receive `[]` from `GET /:id/findings` and must retain findings from sync results locally. |
| **11. Evidence Operations** | `evidenceIntent`, `evidenceConfirm`, `evidenceDiscard`, `evidenceDownload`, `evidenceStatus` | `POST /v1/evidence/intents`, `POST /v1/evidence/:id/confirm`, `POST /v1/evidence/:id/discard`, `GET /v1/evidence/:id`, `GET /v1/evidence/:id/download` | `api.evidence_create_intent`, `api.evidence_confirm`, `api.evidence_discard`, `api.evidence_get_status`, `api.evidence_get_download` (`068`, `081`, `084`, `090`) | **Fixed in Backend + Frontend Mismatch FE-M-02**: Backend now exposes `GET /v1/evidence/:id?tenantId=` (`api.evidence_get_status`) and maps `evidence_object_changed` to `409`. Frontend `evidenceStatus` must pass `?tenantId=`. |
| **12. Scheduling** | `listSchedules`, `listOccurrences`, `createSchedule`, `cancelSchedule`, `reassignSchedule`, `upgradeSchedule` | `GET /v1/schedules`, `GET /v1/occurrences`, `POST /v1/schedules`, `POST /v1/schedules/:id/{cancel,reassign,upgrade}` | `api.v_schedules`, `api.v_occurrences`, `api.schedule_create`, `api.schedule_cancel`, `api.schedule_reassign`, `api.schedule_upgrade` (`069`, `074`, `088`) | **Fixed in Backend**: Mapped `schedule_start_too_far` and `schedule_end_too_far` (`DB 088`) to `422`. Yearly frequency is rejected on `POST /v1/schedules` (`400`) while existing yearly rows are readable. |

### 2.2 Actionable Frontend Contract Mismatches to Port in `sentriq_ui_prod`
1. **FE-M-01 — Allow In-Place Edit on Published Forms (`lib/forms/backend-forms.ts` line 235)**:
   - *Current UI*: `edit: s === "draft" && has(p, "hse.forms.manage")`
   - *Required after DB `202612040001` & `202612040002`*: `edit: (s === "draft" || s === "published") && has(p, "hse.forms.manage")`. On staging, `PUT /v1/forms/:id` on a published form updates the template in place, increments `revision`, and appends a new published snapshot row in `hse.form_versions` without requiring a submit/approve cycle.
2. **FE-M-02 — Include `tenantId` Query Parameter on `evidenceStatus` (`lib/server/client.ts` line 97)**:
   - *Current UI*: `evidenceStatus: (id: string) => request<{ scanState: EvidenceScanState }>("GET", \`/v1/evidence/\${encodeURIComponent(id)}\`)`
   - *Required for DB `084` (`api.evidence_get_status(p_tenant_id, p_evidence_id)`) and Backend `GET /v1/evidence/:id?tenantId=`*:
     `evidenceStatus: (id: string, tenantId: string) => request<{ id: string; status: string; scanState: EvidenceScanState; fileName: string; sizeBytes: number }>("GET", \`/v1/evidence/\${encodeURIComponent(id)}?tenantId=\${encodeURIComponent(tenantId)}\`)`
3. **FE-M-03 — Do Not Send `tenantId` in `PUT /v1/forms/:id` Body**:
   - `SaveFormDto` (`PUT /v1/forms/:id`) accepts `{ expectedRevision, title, category, definition, languages? }`. Because global `ValidationPipe` runs with `forbidNonWhitelisted: true`, sending `tenantId` in the `PUT` body triggers `400 Bad Request`.
4. **FE-M-04 — Add Error Code Translations for DB `084` / `088` / `090`**:
   - Add UI error mappings for `evidence_object_changed` (`409`), `schedule_start_too_far` (`422`), and `schedule_end_too_far` (`422`) from the updated table in `docs/api-contract-forms.md`.

---

## 3. P0 — Inspection Authorization & Unassigned Draft Visibility (Separate Database Proposal)

### 3.1 Exact Root Cause Analysis
1. **Why "Unassigned" or Other Inspectors' Drafts Are Visible Without `mine=true`**:
   - In `202611190001_sentriq_hse.sql` (line 148), `hse.inspections.inspector_membership_id` is `uuid NOT NULL`. Every draft inspection — whether started manually via `api.inspection_sync` or pre-generated 30 days ahead by `api.schedule_create` / `private.schedule_generate` — has an `inspector_membership_id`.
   - In `202611190001_sentriq_hse.sql` (lines 638–643) and `202611250092_hse_cancelled_read_helper.sql`, the `SELECT` RLS policy `inspections_read` on `hse.inspections` is:
     ```sql
     CREATE POLICY inspections_read ON hse.inspections FOR SELECT TO authenticated USING (
       not private.inspection_is_cancelled(id)
       and (
         private.can_access_hse(tenant_id, 'hse.inspections.read', site_id)
         or (
           inspector_membership_id = private.current_membership_id(tenant_id)
           and private.can_access_hse(tenant_id, 'hse.inspections.create', site_id, false, 'inspection', id)
         )
         or (status in ('submitted', 'in_review') and review_stage is not null and ...)
       )
     );
     ```
   - Notice the first branch: `private.can_access_hse(tenant_id, 'hse.inspections.read', site_id)` passes `p_record_type = null, p_record_id = null`. Whenever an employee/inspector holds a site-scoped or tenant-scoped `hse.inspections.read` grant (which `api.inspection_sync` currently requires on `start` per `202611250061_hse_inspection_sync.sql`), `private.can_access_hse(tenant_id, 'hse.inspections.read', site_id)` evaluates to `true` for **every row at that site**, including `status = 'draft'` rows belonging to other inspectors (`inspector_membership_id <> private.current_membership_id(tenant_id)`) or untouched future schedule drafts!
   - Meanwhile, the Backend's `mine=true` filter in `src/inspections/read.service.ts` is a query filter (`inspectorMembershipId = eq.<caller_membership_id>`), **not** an access-control boundary: if a client calls `GET /v1/inspections?tenantId=<id>` without `mine=true` or calls `GET /v1/inspections/:id` directly, PostgreSQL RLS returns the draft row.

2. **Why DE's Existing Scratch Drafts `099`, `100`, `101` Do Not Solve Site-Wide Draft Exposure**:
   - We inspected DE's draft migrations in `elmasry-platform/sentriq`:
     - `202611250099_hse_inspection_template_version.sql` (adds `template_version` column to `hse.inspections`),
     - `202611250100_hse_assigned_inspections_page.sql` (adds `private.assigned_inspection_ids` and `api.list_assigned_inspections` querying `iam.task_assignments`),
     - `202611250101_hse_assigned_only_route.sql` (adds `api.is_assigned_only_inspection_reader`).
   - Those three migrations are **not on TEST** and only optimize pagination for callers whose `hse.inspections.read` grant is restricted to `assignment_only` rows in `iam.task_assignments`. They do **not** modify `inspections_read` on `hse.inspections`, nor do they prevent a site-scoped `hse.inspections.read` holder from reading another inspector's `status = 'draft'` inspection.
   - Per engineering rules, **we have not added `list_assigned_inspections` or `is_assigned_only_inspection_reader` to the Backend**.

### 3.2 Proposed Database Remediation (For DE / Instinct Review — Not Applied in Sandbox)
To enforce at the PostgreSQL RLS layer that `status = 'draft'` inspections are visible **only** to their assigned inspector (`inspector_membership_id = private.current_membership_id(tenant_id)`) or to a site/company manager holding `hse.inspections.manage`, apply the following migration after DE/owner sign-off:

```sql
-- Proposed Migration: 202612040003_hse_draft_inspection_visibility_rls.sql
-- Purpose: Prevent non-owner inspectors with site-scoped hse.inspections.read from seeing
-- other inspectors' draft inspections or untouched schedule drafts unless they hold
-- hse.inspections.manage at the site/tenant.

CREATE OR REPLACE FUNCTION private.can_read_inspection(
  p_tenant_id uuid,
  p_inspection_id uuid,
  p_site_id uuid,
  p_inspector_membership_id uuid,
  p_status text,
  p_review_stage text
) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $f$
  SELECT
    not private.inspection_is_cancelled(p_inspection_id)
    and (
      -- 1. Draft inspections: visible ONLY to the assigned inspector or a manager with hse.inspections.manage
      case
        when p_status = 'draft' then
          (
            p_inspector_membership_id = private.current_membership_id(p_tenant_id)
            and (
              private.can_access_hse(p_tenant_id, 'hse.inspections.read', p_site_id, false, 'inspection', p_inspection_id)
              or private.can_access_hse(p_tenant_id, 'hse.inspections.create', p_site_id, false, 'inspection', p_inspection_id)
            )
          )
          or private.can_access_hse(p_tenant_id, 'hse.inspections.manage', p_site_id, false, 'inspection', p_inspection_id)
        -- 2. Non-draft inspections (submitted, in_review, returned, approved): visible to site readers, owner, or active stage reviewer
        else
          private.can_access_hse(p_tenant_id, 'hse.inspections.read', p_site_id, false, 'inspection', p_inspection_id)
          or (
            p_inspector_membership_id = private.current_membership_id(p_tenant_id)
            and private.can_access_hse(p_tenant_id, 'hse.inspections.create', p_site_id, false, 'inspection', p_inspection_id)
          )
          or (
            p_status in ('submitted', 'in_review')
            and p_review_stage is not null
            and private.can_access_hse(p_tenant_id, private.review_stage_permission(p_review_stage), p_site_id, false, 'inspection', p_inspection_id)
          )
      end
    );
$f$;

REVOKE ALL ON FUNCTION private.can_read_inspection(uuid, uuid, uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;

DROP POLICY IF EXISTS inspections_read ON hse.inspections;
CREATE POLICY inspections_read ON hse.inspections
  FOR SELECT TO authenticated
  USING (
    private.can_read_inspection(tenant_id, id, site_id, inspector_membership_id, status, review_stage)
  );
```

---

## 4. P1 — Evidence Lifecycle & Separate Malware Scanner / Worker Architecture Proposal

### 4.1 Safe Backend & Contract Fixes Implemented in Sandbox
1. **`evidence_object_changed` (`DB 084` / `DB 090`) Mapped to `409 Conflict`**:
   - Added `evidence_object_changed: 409` to `EVIDENCE_ERROR_STATUS` in `src/evidence/evidence.service.ts`, added `"evidence_object_changed"` to `mapped_http` in `test/db-raised-names.json`, and documented its EN/AR UI text in `docs/api-contract-forms.md`.
2. **`GET /v1/evidence/:id?tenantId=<uuid>` Wired to `api.evidence_get_status` (`DB 084`)**:
   - Added `@Get(':id')` to `src/evidence/evidence.controller.ts` and `getStatus(token, id, tenantId)` to `src/evidence/evidence.service.ts`, forwarding the caller's bearer token to `api.evidence_get_status(p_tenant_id, p_evidence_id)`.
3. **Honest State of Current Worker Verification**:
   - `worker/src/verify.ts` checks magic-byte headers (`%PDF-`, JPEG `FF D8 FF`, PNG `89 50 4E 47`) and rejects `/JS` or `/JavaScript` tokens in PDFs. As explicitly stated in `worker/README.md` and `docs/api-contract-forms.md`, **this is file-header verification only, not malware scanning**. No malware scanner vendor or engine is claimed in code.

### 4.2 Separate Architecture Proposal: Real Malware Scanning & Secure Worker Execution Model
1. **Database & Storage Identity Model (Already Defined in Migrations `084`, `085`, `086`, `089`)**:
   - Migrations `084`–`089` revoke `EXECUTE` on `api.evidence_worker_*` from `public`, `anon`, `authenticated`, and `service_role`, and grant `EXECUTE` exclusively to the non-login role `sentriq_evidence_worker` (`CONNECTION LIMIT 3`).
   - Storage RLS policies `hse_evidence_worker_select`, `hse_evidence_worker_delete`, and `hse_quarantine_worker_insert` (`086`/`089`) allow object access only when `auth.uid()` is registered in `private.evidence_worker_users` (which enforces via trigger `private.guard_evidence_worker_user` that the worker user has **zero** `iam.memberships` rows).
2. **Proposed Provisioning & Execution Model (No `service_role` in Backend or Worker)**:
   - **Step 1 (One-Time Provisioning by Platform DBA)**:
     1. Create a dedicated Supabase Auth user `evidence-worker@internal.sentriq.local` with zero `iam.memberships` rows.
     2. Insert its `auth.users.id` into `private.evidence_worker_users(user_id, note)`.
     3. Issue a short-lived JWT (or sign in via Supabase Auth in the isolated Worker runner) with role claim `"role": "sentriq_evidence_worker"` (or grant `sentriq_evidence_worker` to `authenticated` inside a security-definer check gated by `exists (select 1 from private.evidence_worker_users where user_id = auth.uid())`).
   - **Step 2 (Malware Scanning Pipeline in Isolated Worker Container)**:
     1. Run the Evidence Worker (`worker/dist/main.js`) as a scheduled container job (e.g., Cloud Run Job / ECS Task every 60s) alongside a local ClamAV (`clamd`) sidecar container with daily `freshclam` signature updates.
     2. In `worker/src/run.ts` (`scanOne`), after `checkBytes(row.mimeType, bytes)` passes magic-byte verification, stream `bytes` over a local Unix socket (`INSTREAM` command) to `clamd`:
        - `INSTREAM -> OK`: report `p_state = 'clean'` via `api.evidence_worker_report_scan`.
        - `INSTREAM -> <SIGNATURE> FOUND`: report `p_state = 'infected'`, `p_reason = 'malware_detected'` via `api.evidence_worker_report_scan`, triggering the quarantine pass (`api.evidence_worker_quarantine` -> copy to `sentriq-hse-quarantine` -> delete from `sentriq-hse-evidence` -> `api.evidence_worker_quarantine_done`).
        - `clamd` unreachable/timeout: fail closed (do not call `evidence_worker_report_scan`; leave row `not_scanned` for next retry).

---

## 5. P1 — Scheduling Lifecycle & External Scheduler Architecture Proposal

### 5.1 Current Scheduling Behavior (`DB 069`, `074`, `088`)
1. **Creation (`POST /v1/schedules` -> `api.schedule_create`)**:
   - Validates tenant management permission (`private.can_manage_tenant(p_tenant_id)`), active inspector site access (`hse.inspections.create`), distinct reviewer membership, published template, and date bounds (`p_start_date >= today`, `p_start_date <= today + 730` [`schedule_start_too_far`], `p_end_date <= p_start_date + 7300` [`schedule_end_too_far`]).
   - Immediately calls `private.schedule_generate((now() at time zone p_timezone)::date + 30, v_id)` inside the same transaction, pre-generating occurrences and draft inspections for the first **30 days** (`min(30 days, 60 occurrences)`).
2. **Ongoing Generation Gap Beyond Day 30**:
   - `private.schedule_generate(p_until date, p_schedule_id uuid default null)` is granted **only** to `service_role` (`202611250088_hse_schedule_hardening.sql` line 222: `revoke all on function private.schedule_generate(date, uuid) from public, anon, authenticated; grant execute on function private.schedule_generate(date, uuid) to service_role;`).
   - There is no `api.schedule_generate_run` RPC in `elmasry-platform/sentriq` migrations `069`–`101`, and the NestJS Backend deliberately holds no `service_role` key. Therefore, occurrences beyond the initial 30-day window are not automatically generated until a scheduler trigger is provisioned.
3. **Idempotency of `private.schedule_generate`**:
   - In `202611250069_hse_scheduling.sql`, `hse.inspection_occurrences` has `UNIQUE (schedule_id, local_date)` and `private.schedule_generate` uses `ON CONFLICT (schedule_id, local_date) DO NOTHING` before creating the draft `hse.inspections` row. Re-running `private.schedule_generate` for the same date window is strictly idempotent.

### 5.2 Proposed Scheduler Execution Model (Zero `service_role` in Backend)
We recommend **Option A (Database-Native `pg_cron`)** as primary, or **Option B (Dedicated `sentriq_schedule_worker` Role)** if external worker observability is preferred:

- **Option A — Database-Native `pg_cron` Job (Recommended, Zero External Credentials)**:
  ```sql
  -- Runs daily at 01:00 UTC inside PostgreSQL as database owner; extends all active schedules 30 days ahead.
  SELECT cron.schedule(
    'sentriq-hse-schedule-generate-30d',
    '0 1 * * *',
    $$SELECT private.schedule_generate((now() at time zone 'UTC')::date + 30, null);$$
  );
  ```
- **Option B — Dedicated Non-Login Role `sentriq_schedule_worker` (Mirrors `084` Evidence Worker)**:
  ```sql
  DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sentriq_schedule_worker') THEN
      CREATE ROLE sentriq_schedule_worker NOLOGIN CONNECTION LIMIT 2;
    END IF;
  END $$;
  GRANT USAGE ON SCHEMA api TO sentriq_schedule_worker;

  CREATE OR REPLACE FUNCTION api.schedule_worker_generate(p_horizon_days integer DEFAULT 30)
  RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
  BEGIN
    IF p_horizon_days IS NULL OR p_horizon_days NOT BETWEEN 1 AND 90 THEN
      RAISE EXCEPTION 'schedule_horizon_invalid' USING ERRCODE = '22023';
    END IF;
    RETURN private.schedule_generate((now() at time zone 'UTC')::date + p_horizon_days, null);
  END $f$;

  REVOKE ALL ON FUNCTION api.schedule_worker_generate(integer) FROM PUBLIC, anon, authenticated, service_role;
  GRANT EXECUTE ON FUNCTION api.schedule_worker_generate(integer) TO sentriq_schedule_worker;
  ```

### 5.3 Unresolved Owner Decisions on Scheduling
| Decision ID | Topic | Current State in Code & DB | Owner Decision Required |
|---|---|---|---|
| **SCHED-OD-01** | Yearly frequency (`frequency = 'yearly'`) | `CreateScheduleDto` rejects `'yearly'` with `400`; DB `069`/`088` also rejects `'yearly'` (`schedule_frequency_not_allowed`). Existing yearly rows remain readable. | Confirm whether yearly schedules remain permanently removed or should be re-enabled with a >30-day generation horizon. |
| **SCHED-OD-02** | Overdue calculation on `api.v_occurrences` | Provisional rule in DB `069`: `i.status in ('draft', 'returned') and now() > i.due_at and not o.cancelled`. | Confirm whether `submitted` / `in_review` inspections past `due_at` count as inspector-overdue or review-SLA-overdue (DB `078`). |
| **SCHED-OD-03** | Schedule `reviewer_membership_id` routing | Stored on `hse.inspection_schedules` and validated (`reviewer_same_as_inspector`, `reviewer_not_in_tenant`), but not wired into `api.inspection_sync` submit routing. | Decide whether `reviewer_membership_id` on a schedule pins the Stage 1 reviewer or remains informational. |
| **SCHED-OD-04** | `POST /v1/schedules/:id/upgrade` effect on pre-generated drafts | `api.schedule_upgrade` updates `form_version_id` on `hse.inspection_schedules` for future occurrences, leaving already-generated untouched drafts on the old version. | Confirm whether `schedule_upgrade` should also upgrade untouched future draft inspections (`private.schedule_draft_untouched`). |

---

## 6. P2 — Complete 7-Tier Database Contract Classification (`src/db-contract.ts` & `scripts/check-db-contract.sql`)

Every `api` view and RPC called by the Backend (`src/`) or Evidence Worker (`worker/src/`) is now cataloged in `src/db-contract.ts` and checked by `scripts/check-db-contract.sql` (45 total objects: 10 views, 29 backend RPCs, 6 worker RPCs).

### 6.1 Verification run against TEST (5 December 2026, read-only catalog query)

`scripts/check-db-contract.sql` was run against the TEST project's catalog (`pg_proc`, `pg_class`, `has_function_privilege`; no writes). Result: **44/44 callable objects PRESENT and VERIFIED**. The 45th entry, `inspection_reopen`, is excluded by design: no database function exists and the route never calls one.

Corrections applied while importing this work, each checked against that catalog and against the migration source in `elmasry-platform/sentriq`:

- **25 entries were marked `status: 'pending'`** although the object is present on TEST with the required grant. They are now `on_test`. `pendingDbObjects()` therefore reports only `inspection_reopen`.
- **9 argument lists were wrong** and are now the real input-argument names: `authorize`, `can_list_inspections`, `inspection_reassign`, `inspection_review_decide`, `inspection_resubmit`, `evidence_worker_report_scan` (no `p_reason`), `evidence_worker_quarantine_done` and `evidence_worker_cleanup_done` (both take `p_evidence_ids uuid[]`), `evidence_worker_cleanup` (`p_dry_run, p_limit`).
- **11 security models were wrong** and are now the catalog value: `can_list_inspections` is `security_definer`; the seven `form_*` lifecycle RPCs, `inspection_sync` and `inspection_resubmit` are `security_invoker`; `evidence_usage` is `security_definer`.
- The SQL check now compares **input-argument names only** (`proargtypes` length), so table-returning RPCs such as `list_my_entitlements` verify; it also compares the **security model**, which it previously selected but never checked.

| Object (`api.*`) | Kind | Caller | Migration Source | `present_in_migration_source` | `present_on_test` | `signature_verified` | `grant_verified` | `real_route_verified` | `mock_tested_only` | `not_proven` |
|---|---|---|---|---|---|---|---|---|---|---|
| `v_memberships` | view | backend | `earlier` | YES | YES | YES | YES | YES | NO | NO |
| `list_my_entitlements` | rpc | backend | `earlier` | YES | YES | YES (`p_tenant_id`) | YES | YES | NO | NO |
| `authorize` | rpc | backend | `earlier` | YES | YES | YES (`p_tenant_id,p_permission_key,p_action,p_site_id,p_org_unit_id,p_task_kind,p_task_id`) | YES | YES | NO | NO |
| `can_list_inspections` | rpc | backend | `093` | YES | YES | YES (`p_tenant_id,p_site_id`) | YES | NO | YES | NO |
| `form_validate` | rpc | backend | `058` | YES | YES | YES (`p_tenant_id,p_title,p_languages,p_definition`) | YES | YES | NO | NO |
| `form_create_draft` | rpc | backend | `058` | YES | YES | YES (`p_tenant_id,p_title,p_category,p_definition,p_languages`) | YES | YES | NO | NO |
| `form_save_draft` | rpc | backend | `058` | YES | YES | YES (`p_id,p_expected_revision,p_title,p_category,p_definition,p_languages`) | YES | YES | NO | NO |
| `form_submit_for_approval` | rpc | backend | `058` | YES | YES | YES (`p_id,p_expected_revision,p_change_note`) | YES | YES | NO | NO |
| `form_return_to_draft` | rpc | backend | `058` | YES | YES | YES (`p_id,p_expected_revision,p_reason`) | YES | YES | NO | NO |
| `form_approve_publish` | rpc | backend | `058` | YES | YES | YES (`p_id,p_expected_revision`) | YES | YES | NO | NO |
| `form_set_status` | rpc | backend | `058` | YES | YES | YES (`p_id,p_expected_revision,p_status,p_reason`) | YES | YES | NO | NO |
| `form_clone` | rpc | backend | `058` | YES | YES | YES (`p_id,p_title`) | YES | YES | NO | NO |
| `form_compare_versions` | rpc | backend | `058` | YES | YES | YES (`p_id,p_from,p_to`) | YES | YES | NO | NO |
| `form_version_get` | rpc | backend | `058` | YES | YES | YES (`p_template_id,p_version`) | YES | YES | NO | NO |
| `v_forms` | view | backend | `058` | YES | YES | YES | YES | YES | NO | NO |
| `v_form_versions` | view | backend | `058` | YES | YES | YES | YES | YES | NO | NO |
| `v_inspections` | view | backend | `earlier (M0001)` | YES | YES | YES | YES | NO | YES | NO |
| `v_inspection_reviews` | view | backend | `earlier (M0001)` | YES | YES | YES | YES | NO | YES | NO |
| `v_findings` | view | backend | `earlier (M0001)` | YES | YES | YES | YES | NO | YES | NO |
| `v_review_queue` | view | backend | `070 (local draft)` | YES | YES | YES | YES | NO | YES | YES |
| `v_inspection_history` | view | backend | `062 (M04)` | YES | YES | YES | YES | NO | YES | YES |
| `inspection_reassign` | rpc | backend | `062 (M04)` | YES | YES | YES (`p_id,p_expected_revision,p_membership_id`) | YES | NO | YES | YES |
| `inspection_sync` | rpc | backend | `061 (M03)` | YES | YES | YES (`p_ops`) | YES | NO | YES | YES |
| `inspection_review_decide` | rpc | backend | `062 (M04)` | YES | YES | YES (`p_id,p_expected_revision,p_decision,p_reason,p_flagged_question_ids`) | YES | NO | YES | YES |
| `inspection_resubmit` | rpc | backend | `062 (M04)` | YES | YES | YES (`p_id,p_expected_revision,p_reply`) | YES | NO | YES | YES |
| `inspection_reopen` | rpc | backend | `none in 060-070 (route answers 501, no call made)` | NO | NO | NO | NO | NO | YES | YES |
| `evidence_discard` | rpc | backend | `068` | YES | YES | YES (`p_tenant_id,p_evidence_id`) | YES | NO | YES | YES |
| `evidence_create_intent` | rpc | backend | `063 (M05)` | YES | YES | YES (`p_tenant_id,p_linked_type,p_linked_id,p_file_name,p_mime_type,p_size_bytes,p_original_sha256,p_supersedes,p_client_request_id`) | YES | NO | YES | YES |
| `evidence_confirm` | rpc | backend | `063 (M05)` | YES | YES | YES (`p_tenant_id,p_evidence_id,p_sha256`) | YES | NO | YES | YES |
| `evidence_get_status` | rpc | backend | `084` | YES | YES | YES (`p_tenant_id,p_evidence_id`) | YES | NO | YES | YES |
| `evidence_get_download` | rpc | backend | `063 (M05)` | YES | YES | YES (`p_tenant_id,p_evidence_id`) | YES | NO | YES | YES |
| `evidence_usage` | rpc | backend | `none yet (DE redraft, user token; Backend calls it only when evidenceFlags.usageRpc is on)` | NO | YES | NO | NO | NO | YES | YES |
| `evidence_get_pending` | rpc | backend | `DE draft 083 (not applied anywhere; used only when evidenceFlags.contentCheck is on)` | YES | YES | YES (`p_tenant_id,p_evidence_id`) | YES | NO | YES | YES |
| `evidence_worker_pending_scans` | rpc | worker | `084` | YES | YES | YES (`p_limit`) | YES | NO | YES | YES |
| `evidence_worker_report_scan` | rpc | worker | `084` | YES | YES | YES (`p_tenant_id,p_evidence_id,p_state,p_sha256,p_size_bytes,p_detected_mime,p_object_id,p_object_etag`) | YES | NO | YES | YES |
| `evidence_worker_quarantine` | rpc | worker | `085` | YES | YES | YES (`p_limit`) | YES | NO | YES | YES |
| `evidence_worker_quarantine_done` | rpc | worker | `085` | YES | YES | YES (`p_evidence_ids`) | YES | NO | YES | YES |
| `evidence_worker_cleanup` | rpc | worker | `085` | YES | YES | YES (`p_dry_run,p_limit`) | YES | NO | YES | YES |
| `evidence_worker_cleanup_done` | rpc | worker | `085` | YES | YES | YES (`p_evidence_ids`) | YES | NO | YES | YES |
| `v_schedules` | view | backend | `069 (local draft)` | YES | YES | YES | YES | NO | YES | YES |
| `v_occurrences` | view | backend | `069 (local draft)` | YES | YES | YES | YES | NO | YES | YES |
| `schedule_create` | rpc | backend | `069 (local draft)` | YES | YES | YES (`p_tenant_id,p_site_id,p_template_id,p_title,p_frequency,p_interval,p_start_date,p_end_date,p_timezone,p_due_after_days,p_inspector_membership_id,p_reviewer_membership_id`) | YES | NO | YES | YES |
| `schedule_cancel` | rpc | backend | `069 (local draft)` | YES | YES | YES (`p_id,p_expected_revision,p_reason`) | YES | NO | YES | YES |
| `schedule_reassign` | rpc | backend | `069 (local draft)` | YES | YES | YES (`p_id,p_expected_revision,p_membership_id`) | YES | NO | YES | YES |
| `schedule_upgrade` | rpc | backend | `069 (local draft)` | YES | YES | YES (`p_id,p_expected_revision`) | YES | NO | YES | YES |

---

## 7. P2 — Review / Reopen & Inspection Performance Boundaries

1. **Reopen Contract (`POST /v1/inspections/:id/reopen`)**:
   - No `api.inspection_reopen` function exists in migrations `0001`–`101` or `202612040002`.
   - `ReviewsController.reopen` continues to return HTTP `501 { code: 'reopen_not_available' }` without issuing any database call, verified by `src/hse-readiness.spec.ts`.
2. **Inspection List Performance & Keyset Pagination**:
   - `InspectionsReadService.listPage` keeps the verified split-predicate keyset implementation (tie-breaker query on `updatedAt = cursor.t AND id < cursor.id` followed by range query on `updatedAt < cursor.t` when needed) and site-scoped `can_list_inspections` fallback in `CapabilitiesService`.
   - **Honesty Statement**: All tests executed in this sandbox and in `scripts/benchmark-inspection-list.mjs` run against in-memory/mocked harnesses. They verify filter construction, pagination continuity, and zero-row short-circuiting, and **do not prove PostgreSQL query-plan improvements, index selection (`094`/`095`), or RLS execution times on TEST or Production**.
3. **Confirmed Defects Fixed vs Unproven / Blocked Concerns**:
   - **Confirmed & Fixed in Code**:
     - `evidence_object_changed` (`DB 084`/`090`) was unmapped and caused HTTP `502` on `POST /v1/evidence/:id/confirm` -> Fixed (`409 { code: 'evidence_object_changed' }`).
     - `GET /v1/evidence/:id?tenantId=` (`api.evidence_get_status`, `DB 084`) was missing from `EvidenceController` / `EvidenceService` -> Implemented and tested.
     - `schedule_start_too_far` and `schedule_end_too_far` (`DB 088`) were unmapped and caused HTTP `502` on `POST /v1/schedules` -> Fixed (`422 { code }`).
     - `scripts/check-db-contract.sql` was missing 18 Backend/Worker objects (only 27 of 45 present) -> Upgraded to all 45 objects with signature, `security_invoker`, and grant checks plus `--static` CLI mode.
   - **Requires Database / Infrastructure Action Outside Backend Sandbox**:
     - Applying `202612040003_hse_draft_inspection_visibility_rls.sql` (Section 3.2) to close non-owner draft visibility when a user holds site-wide `hse.inspections.read`.
     - Provisioning the ClamAV sidecar + `private.evidence_worker_users` identity for the Evidence Worker (Section 4.2).
     - Provisioning `pg_cron` or `sentriq_schedule_worker` to run `private.schedule_generate` beyond the initial 30-day window (Section 5.2).
