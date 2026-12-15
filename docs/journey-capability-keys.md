# Capability keys for the journey

CONTRACT.md §0.1 spells each endpoint's capability flat (`manage_structure`, `publish_forms`, …); the permission catalogue
keys permissions dotted. The database side of this change published the authoritative list: nine new dotted keys it is
adding, and nine existing keys that are reused. This is that list.

`src/common/capability.guard.ts` holds the same table (`CAPABILITY_KEY_MAP`). A route declares the contract's spelling and
the database receives the catalogue key, so a UI slot and a route can never disagree about which permission they mean.
The guard asks `api.effective_permission` for that key first (the company access rules, including the task-scope deny
rows below) and falls back to `api.authorize` only when no rule row exists; see `docs/journey-db-requirements.md`.

| # | Slot | Dotted key | New or existing | Holders |
|---|---|---|---|---|
| 1 | accessPlatformWorkspace | `platform.workspace.access` | new | owner, subowner |
| 2 | managePlatformOperators | `platform.operators.manage` | new | owner only — the database raises `owner_only` for a subowner |
| 3 | managePlatformTenants | `platform.tenants.manage` | new | owner, subowner |
| 4 | managePlatformInvitations | `platform.invitations.manage` | new | owner, subowner |
| 5 | accessCompanyWorkspace | `core.workspace.access` | new | owner, subowner, company_superadmin, company_admin |
| 6 | manageStructure | `core.structure.manage` | existing | owner, company_superadmin |
| 7 | manageUserLifecycle | `iam.members.lifecycle` | new | owner, company_superadmin |
| 8 | manageCompanyAccess | `iam.access_rules.manage` | new | owner, company_superadmin |
| 9 | viewCompanyEntitlements | `core.entitlements.read` | new | read only: company workspace personas plus both platform personas |
| 10 | publishForms | `hse.forms.approve` | existing | owner, company_superadmin, closure_reviewer |
| 11 | manageForms | `hse.forms.manage` | existing | owner, subowner, company_superadmin, company_admin |
| 12 | startInspection | `hse.inspections.create` | existing | owner, company_superadmin, company_admin, inspector, closure_reviewer |
| 13 | createCorrectiveAction | `hse.actions.manage` | existing | owner, company_superadmin, company_admin, closure_reviewer |
| 14 | advanceAssignedAction | `hse.actions.update_assigned` | existing | company_superadmin, company_admin, action_assignee on own records only (the database decides "own") |
| 15 | verifyActionClosure | `hse.actions.close_review` | existing | owner, company_superadmin, closure_reviewer; company_admin scoped to critical/high |
| 16 | verifyCriticalClosure | `hse.actions.close_review.critical` | new | owner, company_superadmin, closure_reviewer; company_admin refused by a task-scope deny row |
| 17 | exportReports | `export` | existing | all HSE personas |
| 18 | viewHseOverview | `hse.dashboard.read` | existing | every persona that holds `view_hse_overview` |

Two rules that are not capabilities and cannot be granted by a key:

- An assignee can never close their own action (`api.hse_action_transition` raises `self_closure_forbidden`), and only the
  Platform Owner manages subowners (`owner_only`). Both are enforced in the database, so a frontend guard is presentation.
- The company admin's critical/high closure refusal is a task-scope deny row in `iam.company_access_rules`
  (`scope_type = 'task'`, `rule = 'denied'`), never a role check in the UI.
