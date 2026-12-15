# Capability keys for the journey: the mapping the frontend and database need

CONTRACT.md §0.1 spells each endpoint's capability flat (`manage_structure`, `publish_forms`, …). The permission
catalogue in this product keys permissions dotted. This is the one table where the two meet.

**What is attested in this repository.** Only `hse.actions.manage`, `hse.findings.read` and `hse.findings.manage` appear
in this repo's own source (the `api.action_create` guard and the `hse.findings` row policy notes in
`src/actions/actions.service.ts` and `src/findings/findings.service.ts`). Every other dotted key below is a **proposal** in
the product's own naming shape; the database PR must confirm each one against `iam.permission_catalog` or publish its
correction, and this file is updated in the same pass. Nothing here is a flat key invented to fill a slot.

`src/common/capability.guard.ts` holds the same mapping as `CAPABILITY_KEY_MAP`; a key with no dotted entry there is sent
to `api.authorize` as CONTRACT spells it, which fails closed until the database answers.

| # | Slot | Dotted key | Evidence | Holders (SPEC §2.1 matrix, then the screen access lines) |
|---|---|---|---|---|
| 1 | accessPlatformWorkspace | `platform.console.access` | proposal | owner, subowner |
| 2 | managePlatformOperators | `iam.platform_operators.manage` | proposal | owner only — the database raises `owner_only` for a subowner (structural rule) |
| 3 | managePlatformTenants | `core.tenants.manage` | proposal | owner, subowner (SPEC S26/S27; no matrix row) |
| 4 | managePlatformInvitations | `iam.platform_invitations.manage` | proposal | owner, subowner (SPEC S29; no matrix row) |
| 5 | accessCompanyWorkspace | `core.company.access` | proposal | owner, subowner, company_superadmin, company_admin |
| 6 | manageStructure | `core.structure.manage` | proposal | owner, company_superadmin |
| 7 | manageUserLifecycle | `iam.users.lifecycle` | proposal | owner, company_superadmin |
| 8 | manageCompanyAccess | `iam.company_access.manage` | proposal | owner, company_superadmin |
| 9 | viewCompanyEntitlements | `core.entitlements.read` | proposal | read only: the company workspace personas plus both platform personas (SPEC S08/S27) |
| 10 | publishForms | `hse.forms.publish` | proposal | owner, company_superadmin, closure_reviewer (matrix row "Publish company forms") |
| 11 | manageForms | `hse.forms.manage` | proposal | owner, subowner, company_superadmin, company_admin (SPEC S12: create/clone are company workspace personas) |
| 12 | startInspection | `hse.inspections.start` | proposal | owner, company_superadmin, company_admin, inspector, closure_reviewer |
| 13 | createCorrectiveAction | `hse.actions.manage` | **attested** (`api.action_create` requires it) | owner, company_superadmin, company_admin, closure_reviewer |
| 14 | advanceAssignedAction | `hse.actions.advance` | proposal | company_superadmin, company_admin, and action_assignee on own records only (the database decides "own") |
| 15 | verifyActionClosure | `hse.actions.verify_closure` | proposal | owner, company_superadmin, closure_reviewer; company_admin scoped to critical/high |
| 16 | verifyCriticalClosure | `hse.actions.verify_critical_closure` | proposal | owner, company_superadmin, closure_reviewer; company_admin refused by a **task-scope deny row**, not a UI guard |
| 17 | exportReports | `hse.reports.export` | proposal | all HSE personas (SPEC S22) |
| 18 | viewHseOverview | `hse.overview.read` | proposal | every persona that holds `view_hse_overview` |

Two notes the frontend can rely on:

- The two structural rules are not capabilities and cannot be granted by a key: an assignee can never close their own
  action (`api.hse_action_transition` raises `self_closure_forbidden`), and only the Platform Owner manages subowners
  (`owner_only`). Both are enforced in the database, so a frontend guard is presentation only.
- The company admin's critical/high closure refusal is entry 16's task-scope deny row, which is data
  (`iam.company_access_rules`, `scope_type = 'task'`, `rule = 'denied'`), never a role check in the UI.
