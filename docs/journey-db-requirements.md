# What the new journey API needs from the database PR

The backend in this branch is written against the database objects below. Every one of them is registered in
`src/db-contract.ts` as `status: 'pending'` and in `scripts/check-db-contract.sql`, so the contract check will flip to
`on_test` the moment the database PR lands them with these names and argument lists. A rename on either side breaks the
call with a PostgREST 404 on the function.

Argument names are `p_*`; every function is `security definer`, granted to `authenticated`, and raises the error names in
`src/common/db-errors.ts` (the contract's machine codes).

## Views (security_invoker, read with the caller's token)

| View | Columns the API reads |
|---|---|
| `api.v_my_tenants` | `id, code, name, name_ar, status, role` — one row per active membership of the caller |
| `api.v_platform_companies` | the tenant profile columns plus `active_module_count` |
| `api.v_platform_operators` | `id, name, name_ar, email, role, mfa_status, status, added_at, last_action_en, last_action_ar` |
| `api.v_platform_invitations` | `id, recipient_name, email, tenant_id, company_name, role_scope, issued_at, expires_at, status` |
| `api.v_company_entitlements` | `id, tenant_id, module_key, name, name_ar, state, duration_days, granted_date, expires_date` |
| `api.v_superadmin_exceptions` | `id, tenant_id, target_person_id, target_person_name, capability_name, capability_name_ar, rationale, expires_date, configured_by, active` |
| `api.v_org_units` | `id, workspaceId, code, name, name_ar, description, description_ar, site_ids` |
| `api.v_people` | `id, workspaceId, badge_code, name, name_ar, email, job_title, job_title_ar, membership_role, primary_site_id, primary_site_name, status, engagement_count` |
| `api.v_engagements` | the engagement columns plus `person_name, person_name_ar, site_name, org_unit_name, supervisor_name, needs_contractor_remediation, revision` |
| `api.v_engagement_notes` | `id, workspaceId, engagement_id, author_name, created_at, text` |
| `api.v_company_access_rules` | `id, workspaceId, person_id, capability_key, capability_label, capability_label_ar, scope_type, scope_detail, scope_detail_ar, rule, explicit_deny_reason, explicit_deny_reason_ar` |
| `api.v_company_invitations` | `id, workspaceId, recipient_name, email, role_label, site_scope, issued_date, expires_date, status` |
| `api.v_library_templates` | `id, code, category, title_en, title_ar, summary_en, summary_ar, typical_users_en, typical_users_ar, version, updated_at, section_count, question_count, sections` |
| `api.v_record_timeline` | `id, record_type, record_id, actor_person_id, actor_role, action_en, action_ar, note, created_at` (filtered by `record_type`/`record_id`) |

`api.v_sites` must also expose `name_ar, location, location_ar, site_lead_name` and an `org_unit_ids` array.

## Functions

| Function | Arguments | Notes |
|---|---|---|
| `platform_company_provision` | `p_name, p_name_ar, p_code, p_industry, p_region, p_superadmin_name, p_superadmin_email, p_client_request_id` | returns `{id, code, entitlement_id, invitation_id}`; one transaction: tenant + `hse_core` 365 days + pending invitation 14 days |
| `platform_company_update` | `p_tenant, p_name, p_name_ar, p_industry, p_region, p_profile_complete` | nullable = leave unchanged |
| `platform_company_status` | `p_tenant, p_status, p_reason` | `reason_required` |
| `platform_entitlement_patch` | `p_tenant, p_entitlement, p_state, p_duration_days, p_expires_date` | `invalid_duration` |
| `platform_exception_create` | `p_tenant, p_target_person, p_capability_name, p_rationale, p_expires_date` | `rationale_required`, `expiry_in_past` |
| `platform_operator_add` | `p_name, p_email` | `owner_only`, `email_exists` |
| `platform_operator_status` | `p_operator, p_status` | `owner_only`, `cannot_deactivate_owner` |
| `platform_invitation_issue` | `p_recipient_name, p_email, p_tenant, p_role_scope, p_client_request_id` | `company_not_found` |
| `platform_invitation_set_status` | `p_invitation, p_status` | `invalid_transition` |
| `site_create` / `site_update` | `p_tenant_id, p_name, p_name_ar, p_code, p_location, p_location_ar, p_site_lead_name, p_status` (+ `p_site_id` on update) | `code_taken` |
| `org_unit_create` / `org_unit_update` | `p_tenant_id, p_code, p_name, p_name_ar, p_description, p_description_ar, p_site_ids` (+ `p_org_unit_id` on update) | `code_taken` |
| `org_unit_set_sites` | `p_tenant_id, p_org_unit_id, p_site_ids` | returns the stored `site_ids`; `site_not_in_tenant` |
| `person_create` | `p_tenant_id, p_badge_code, p_name, p_name_ar, p_email, p_job_title, p_job_title_ar, p_membership_role, p_primary_site_id` | `email_exists`, `site_not_in_tenant` |
| `person_set_status` | `p_tenant_id, p_person_id, p_status` | `manage_user_lifecycle` |
| `engagement_create` | `p_tenant_id, p_person_id, p_engagement_type, p_is_primary, p_site_id, p_org_unit_id, p_contractor_company, p_requires_internal_supervisor, p_internal_supervisor_id, p_start_date, p_end_date` | the SCHEMA §3.3 triggers decide the invariants |
| `engagement_update` | `… , p_expected_revision, …, p_status` | `stale_revision` |
| `engagement_note_add` | `p_tenant_id, p_engagement_id, p_text` | `notes_only_scope_required`, `empty_note` |
| `set_company_access_rule` | `p_rule, p_rule_state, p_reason` | `deny_reason_required`, `scope_not_grantable` |
| `company_invitation_create` | `p_tenant_id, p_recipient_name, p_email, p_role_label, p_site_scope` | `invitation_pending` |
| `company_invitation_resend` | `p_tenant_id, p_invitation` | `not_resendable` |
| `hse_form_from_template` | `p_tenant, p_template, p_title_en, p_title_ar` | `template_not_found`, `copy_conflict` |
| `hse_form_publish` | `p_form, p_revision` | returns `{version, published_at}`; `already_published` |
| `hse_finding_set_status` | `p_finding, p_status, p_note, p_revision` | `invalid_transition`, `stale_revision` |
| `hse_action_create` | `p_finding, p_title_en, p_title_ar, p_scope_en, p_priority, p_assignee, p_reviewer, p_due_date` | `assignee_equals_reviewer`, `due_date_in_past`, `duplicate_action` |
| `hse_action_transition` | `p_action, p_to, p_note, p_reason, p_attach_evidence, p_revision` | `self_closure_forbidden`, `reason_required`, `stale_revision`, `invalid_transition` |
| `hse_inspection_start` | `p_tenant, p_form, p_site, p_facility_area, p_inspector, p_title_en` | returns `{id, code, status, responses}` |
| `hse_inspection_save_responses` | `p_inspection, p_responses, p_revision` | `inspection_not_in_progress`, `unknown_question`, `stale_revision` |
| `hse_inspection_submit` | `p_inspection, p_responses, p_revision` | returns `{finding_ids, codes}`; `already_submitted` |
| `hse_dashboard_company_home` | `p_tenant` | returns the SPEC S02 object: `readiness` (steps + counts + percentage), `siteRollups`, `entitlements`, `activity`, `asOfDate` |
| `hse_dashboard_overview` | `p_tenant, p_site` | returns the CONTRACT §6 object: `inspections`, `findings`, `actions`, `pipeline`, `interventionQueue`, `charts`, `asOfDate` |
| `report_rows` | `p_tenant, p_dataset, p_site` | `p_dataset` in `inspections\|findings\|actions`; returns the SPEC S22 column set for that dataset, tenant-filtered and ordered by code |

## Reconciled against the database PR (elmasry-platform/sentriq #47, feat/new-journey-database, ea1e82c)

Read from the 17 migration files, not from the PR summary.

**Verified, signature matches, no longer pending (8):** `hse_dashboard_company_home(p_tenant)`,
`hse_dashboard_overview(p_tenant, p_site)`, `report_rows(p_tenant, p_dataset, p_site)` and the five views
`v_company_invitations`, `v_library_templates`, `v_platform_invitations`, `v_record_timeline`,
`v_superadmin_exceptions`. The dashboard and report field names in those functions are CONTRACT §6 / SPEC S22's own
(`asOfDate`, `actorInitials`, `closedPct`, `charts[].belowTarget`, the S22 column set), so the shapes agree.

**Still pending (39).** PR #47 as pushed creates none of the platform mutations, none of the company-workspace RPCs
(`site_create`, `site_update`, `org_unit_*`, `person_*`, `engagement_*`, `set_company_access_rule`,
`company_invitation_*`) and none of the journey RPCs (`hse_form_from_template`, `hse_form_publish`,
`hse_inspection_start`, `hse_inspection_save_responses`, `hse_inspection_submit`, `hse_finding_set_status`,
`hse_action_create`, `hse_action_transition`), and it creates 5 of the 14 views. `grep` for each name in the 17 files
returns nothing. The PR summary says the argument names are "met as written"; that is true of the eight objects it
creates, and the rest are still to come, so this backend keeps calling them and the contract check keeps them pending.

Three rulings from that PR are applied here:

1. **`api.assert_tenant_id`, not `api.assert_tenant`.** The backend never called either name directly (it calls
   `api.authorize`), so no code changed; the naming note lives here so nobody adds `assert_tenant` later.
2. **Status vocabularies are supersets.** `submitted` and `approved` serialise as `completed` on every inspection
   response this API returns, mapped once in `src/common/inspection-status.ts` and covered by
   `src/common/inspection-status.spec.ts`; the database keeps the extra values and the wire contract does not grow them.
3. **`responses` is the read path, `answers` is write-only.** No route in this backend reads `answers`; the inspection
   routes return the `responses` array the RPC hands back.

**`p_client_request_id`** is in the database now (its own idempotency migration: `iam.platform_request_keys` plus the
argument on both platform create RPCs), so the two argument lists stay exactly as registered, with the argument.

## Known gap: the capability guard (recorded, not fixed, on purpose)

Every route in this change authorizes through `api.authorize`. The new per-person tri-state rules live in
`iam.company_access_rules`, and the function that evaluates them with SPEC §4.3's precedence is
`api.effective_permission`.

**Consequence today:** a task-scope deny row is enforced by the journey RPCs that carry their own closure rules
(`api.hse_action_transition` raises `self_closure_forbidden` and checks the verify capabilities itself), but it is **not
yet enforced by the guard in front of the read routes**. A caller who api.authorize allows and a deny row refuses can
still read; they cannot close.

**The condition for calling this done:** no route in the new surface authorizes through `api.authorize` alone while a
task-scope deny row exists that should stop it.

**The fix, in the pass that lands the journey RPCs:** move `CapabilityGuard` to `api.effective_permission` with the
caller's membership id as its first argument, and prove it with a test where a deny row refuses a caller that
`api.authorize` would have allowed. It is not done now because it adds a membership read to every request for rules whose
RPCs do not exist yet.

## Two open points for the database side

1. **Capability keys.** CONTRACT.md §0.1 spells the keys flat (`manage_structure`, `publish_forms`, …) while the
   catalogue is dotted (`hse.actions.manage`, …). `src/common/capability.guard.ts` holds the one mapping table
   (`CAPABILITY_KEY_MAP`) and sends the dotted key where one is known; every key with no dotted equivalent yet
   (`manage_structure`, `manage_user_lifecycle`, `manage_company_access`, `view_company_entitlements`, `manage_forms`,
   `publish_forms`, `manage_platform_tenants`, `manage_platform_operators`) is sent as CONTRACT spells it and needs its
   dotted equivalent from the database PR.
2. **`p_client_request_id`.** In the database as of its idempotency migration, on both platform create RPCs. The
   backend sends the caller's `Idempotency-Key` as that argument and requires the header before any write.
