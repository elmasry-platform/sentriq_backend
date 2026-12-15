# What the new journey API needs from the database PR

The backend in this branch is written against the database objects below. Every one of them is registered in
`src/db-contract.ts` and in `scripts/check-db-contract.sql`. All 48 are now `status: 'on_test'` because the database PR
creates them with these names and argument lists (see the reconciliation at the end); a rename on either side breaks the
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
| `platform_company_provision` | `p_name, p_name_ar, p_code, p_industry, p_region, p_superadmin_name, p_superadmin_email, p_client_request_id` | returns `{id, code, entitlementId, invitationId}`; one transaction: tenant + a 365 day entitlement row + a pending invitation for 14 days. The row it writes is keyed `hse_core`, which is **not** the key the HSE check reads (see the database follow-up at the end) |
| `platform_company_update` | `p_tenant, p_name, p_name_ar, p_industry, p_region, p_profile_complete` | nullable = leave unchanged |
| `platform_company_status` | `p_tenant, p_status, p_reason` | `reason_required` |
| `platform_entitlement_patch` | `p_tenant, p_entitlement, p_state, p_duration_days, p_expires_date` | `invalid_duration` |
| `platform_exception_create` | `p_tenant, p_target_person, p_capability_name, p_rationale, p_expires_date` | `rationale_required`, `expiry_in_past` |
| `platform_operator_add` | `p_name, p_email` | three answers: `owner_only`, `email_exists`, and `validation_failed` for an address with no `auth.users` row (answered as `operator_invitation_required`, 409) |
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

## Reconciled against the database PR (elmasry-platform/sentriq #47, `feat/new-journey-database`, head 66d0443)

Read from the 25 migration files on that branch, not from the PR summary. Every object this backend calls is now
`status: 'on_test'` in `src/db-contract.ts`, `JOURNEY_PENDING_OBJECTS` is empty, and the static contract check passes over
all 101 objects.

**Verified: 48 of 48.** The 39 that were pending are present, and each one's argument names were read back from the
migration source and matched against what this backend sends:

| Migration | Objects |
|---|---|
| `202612150018_platform_idempotency` | `platform_company_provision`, `platform_invitation_issue` (both take `p_client_request_id`) |
| `202612150019_hse_action_transition` | `hse_action_transition` |
| `202612150021_api_views` | `v_my_tenants`, `v_platform_companies`, `v_platform_operators`, `v_org_units`, `v_people`, `v_engagements`, `v_engagement_notes`, `v_company_access_rules`, `v_company_entitlements`, plus the widened `v_sites` |
| `202612150022_platform_mutations` | `platform_company_update`, `platform_company_status`, `platform_entitlement_patch`, `platform_exception_create`, `platform_operator_add`, `platform_operator_status`, `platform_invitation_set_status` |
| `202612150023_company_workspace_rpcs` | `site_create`, `site_update`, `org_unit_create`, `org_unit_update`, `org_unit_set_sites`, `person_create`, `person_set_status`, `engagement_create`, `engagement_update`, `engagement_note_add`, `set_company_access_rule`, `company_invitation_create`, `company_invitation_resend` |
| `202612150024_journey_rpcs` | `hse_form_from_template`, `hse_form_publish`, `hse_inspection_start`, `hse_inspection_save_responses`, `hse_inspection_submit`, `hse_finding_set_status`, `hse_action_create` |

The evidence recorded on each entry is `present_in_migration_source` + `signature_verified` + `mock_tested_only`.
Nothing carries `present_on_test`: nothing has been applied to a hosted project, so no route has run against a real
database.

Argument lists matched without a single change on this side. Three arguments the database defaults are recorded as
optional in `test/fixtures-rpc-signatures-pending.json`: `set_company_access_rule.p_reason`,
`hse_finding_set_status.p_revision` and `hse_inspection_start.p_title_en`. The API sends all three anyway.

Two view shapes changed under this backend and were checked column by column: `v_company_access_rules` returns
`capability_label_ar` (the same catalogue label as `capability_label`, which is what the database has), and `v_sites`
grew `name_ar, location, location_ar, site_lead_name, org_unit_ids` while keeping `workspaceId`. The mappers read both
spellings, so no code changed.

### The capability guard, fixed in this pass

`CapabilityGuard` now asks `api.effective_permission` before `api.authorize`:

1. It reads the caller's membership id in the active company from `v_memberships` (once per request) and calls
   `api.effective_permission(p_person, p_tenant, p_capability, p_scope_type => 'company', p_scope_id => null)`.
2. An allow row lets the call through. A refusal with `expired`, `task_deny_overrides_broader_allow` or `explicit_deny`
   stops it, whatever the role model says.
3. `inherited_deny` means no rule row exists and the role bindings grant nothing, so the guard then asks
   `api.authorize` with the route's action. That second question is what keeps a read-only role its reads:
   `effective_permission` asks its inherited path for write access only.

So a call passes only when no rule row refuses it **and** the role model grants it, and the change can only narrow what
`api.authorize` allowed before, never widen it. `src/common/capability-guard.http.spec.ts` proves the case that was
missing: a task-scope deny row refuses a caller `api.authorize` would have allowed (403, and `api.authorize` is never
consulted), plus the allow row, the expired rule, the `inherited_deny` fallback, a caller with no membership, and the
platform routes that have no company rule to consult.

The known gap this file used to record is closed: no route in the new surface authorizes through `api.authorize` alone
while a task-scope deny row exists that should stop it.

### Two database facts that change behaviour here

1. **The HSE module key is `hse`, not `hse_core`.** `core.tenant_entitlements` accepts both, but the HSE checks read
   `hse`, so a company whose only entitlement row says `hse_core` gets no HSE access. `MODULE_KEYS` in
   `src/platform/dto.ts` now lists the whole vocabulary the database accepts (`hse`, the five journey keys, `core`,
   `operations`) so the entitlement routes never refuse a key the table holds.
2. **Effective capability comes only from role bindings or a permission profile.** `private.phase1_permission_allowed`
   does not read `iam.member_permissions`, so a per-member allow row written there opens nothing; the per-person rules
   that do count are the `iam.company_access_rules` rows the guard now asks about, and role/profile grants.

### `platform_operator_add` has a third answer

Besides `owner_only` and `email_exists`, the function raises `validation_failed` for an address with no `auth.users`
row: the database does not create identities, so that operator has to be invited first. The route answers it as its own
code, `operator_invitation_required` (409), in `src/platform/operators.service.ts` and in the journey error table of
`docs/api-contract-forms.md`, instead of a generic field error the UI would ask the user to retype.

### The three RPCs the database could not exercise end to end

`hse_inspection_start`, `hse_inspection_save_responses` and `hse_inspection_submit` exist with the right signatures and
guards, and the database PR says it could not run them end to end (starting an inspection needs a published form, a
membership and the RLS context of a real caller). Their correctness therefore rests on the signature match, the guards
written into them and code review, not on an executed run. They are covered here by mocked tests only, and
`hse_inspection_start` carries one behaviour worth knowing: the insert guard only allows a new inspection to start as
`draft`, so the function creates the row as `draft` and moves it to `in_progress` in the same transaction.

### Database follow-up, not this PR's to fix

`api.platform_company_provision` writes its entitlement row with `module_key = 'hse_core'`, and the HSE check reads
`hse`. A company created through that RPC therefore starts with no HSE access until someone adds or renames the row.
The database side needs to decide which key provisioning writes; the backend does not write entitlement rows at all.
