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
| `platform_company_provision` | `p_name, p_name_ar, p_code, p_industry, p_region, p_superadmin_name, p_superadmin_email, p_client_request_id` | returns `{id, code, entitlementId, invitationId, grantId}`; one transaction: tenant + the plan row (`hse_core`, 365 days) + the HSE grant on `hse` that authorization reads + a pending invitation for 14 days |
| `platform_company_update` | `p_tenant, p_name, p_name_ar, p_industry, p_region, p_profile_complete` | nullable = leave unchanged |
| `platform_company_status` | `p_tenant, p_status, p_reason` | `reason_required` |
| `platform_entitlement_patch` | `p_tenant, p_entitlement, p_state, p_duration_days, p_expires_date, p_module_key` (id or key, exactly one) | `invalid_duration`, `entitlement_not_found`, `ambiguous_entitlement`; enabling writes the access grant, disabling suspends it |
| `platform_exception_create` | `p_tenant, p_target_person, p_capability_name, p_rationale, p_expires_date, p_target_email` (id or email, exactly one) | `rationale_required`, `expiry_in_past`, `person_not_found`, `ambiguous_person` |
| `platform_operator_add` | `p_name, p_email` | three answers: `owner_only`, `email_exists`, and `validation_failed` for an address with no `auth.users` row (answered as `operator_invitation_required`, 409) |
| `platform_operator_status` | `p_operator, p_status, p_operator_email` (id or email, exactly one) | `owner_only`, `cannot_deactivate_owner`, `operator_not_found`, `ambiguous_operator` |
| `platform_invitation_issue` | `p_recipient_name, p_email, p_tenant, p_role_scope, p_client_request_id` | `company_not_found` |
| `platform_invitation_set_status` | `p_invitation, p_status, p_email, p_tenant` (id, or email with the company) | `invalid_transition`, `invitation_not_found`, `ambiguous_invitation` |
| `site_create` / `site_update` | `p_tenant_id, p_name, p_name_ar, p_code, p_location, p_location_ar, p_site_lead_name, p_status` (+ `p_site_id` on update) | `code_taken` |
| `org_unit_create` / `org_unit_update` | `p_tenant_id, p_code, p_name, p_name_ar, p_description, p_description_ar, p_site_ids` (+ `p_org_unit_id` on update) | `code_taken` |
| `org_unit_set_sites` | `p_tenant_id, p_org_unit_id, p_site_ids` | returns the stored `site_ids`; `site_not_in_tenant` |
| `person_create` | `p_tenant_id, p_badge_code, p_name, p_name_ar, p_email, p_job_title, p_job_title_ar, p_membership_role, p_primary_site_id` | `email_exists`, `site_not_in_tenant` |
| `person_set_status` | `p_tenant_id, p_person_id, p_status` | `manage_user_lifecycle` |
| `engagement_create` | `p_tenant_id, p_person_id, p_engagement_type, p_is_primary, p_site_id, p_org_unit_id, p_contractor_company, p_requires_internal_supervisor, p_internal_supervisor_id, p_start_date, p_end_date` | the SCHEMA §3.3 triggers decide the invariants |
| `engagement_update` | `… , p_expected_revision, …, p_status` | `stale_revision` |
| `engagement_note_add` | `p_tenant_id, p_engagement_id, p_text` | `notes_only_scope_required`, `empty_note` |
| `list_permission_catalog` | no arguments | returns `permission_key, module_key, feature_key, label, label_ar, module_label, module_label_ar` (the module names joined from `core.modules`), ordered by module then key; refuses anyone who is neither a platform operator nor an active company superadmin with `permission_catalog_not_allowed`. Read by `GET /v1/access-rules/catalogue` |
| `set_company_access_rule` | `p_rule, p_rule_state, p_reason` | `deny_reason_required`, `scope_not_grantable` |
| `company_invitation_create` | `p_tenant_id, p_recipient_name, p_email, p_role_label, p_site_scope` | `invitation_pending` |
| `company_invitation_resend` | `p_tenant_id, p_invitation` | `not_resendable` |
| `hse_form_from_template` | `p_tenant, p_template, p_title_en, p_title_ar` | `template_not_found`, `copy_conflict` |
| `hse_form_publish` | `p_form, p_revision` | returns `{version, published_at}`; `already_published` |
| `hse_finding_set_status` | `p_finding, p_status, p_note, p_revision` | `invalid_transition`, `stale_revision` |
| `hse_action_create` | `p_finding, p_title_en, p_title_ar, p_scope_en, p_priority, p_assignee, p_reviewer, p_due_date` | `assignee_equals_reviewer`, `due_date_in_past`, `duplicate_action` |
| `hse_action_transition` | `p_action, p_to, p_note, p_reason, p_attach_evidence, p_revision` | `self_closure_forbidden`, `reason_required`, `stale_revision`, `invalid_transition` |
| `hse_inspection_start` | `p_tenant, p_form, p_site, p_facility_area, p_inspector, p_title_en` | returns `{id, code, status, responses}`; the route adds the `revision` the row moved to |
| `hse_inspection_save_responses` | `p_inspection, p_responses, p_revision` | `inspection_not_in_progress`, `unknown_question`, `stale_revision`; the route adds the new `revision` |
| `hse_inspection_submit` | `p_inspection, p_responses, p_revision` | returns `{finding_ids, codes}`; `already_submitted` |
| `hse_dashboard_company_home` | `p_tenant` | returns the SPEC S02 object: `readiness` (steps + counts + percentage), `siteRollups`, `entitlements`, `activity`, `asOfDate` |
| `hse_dashboard_overview` | `p_tenant, p_site` | returns the CONTRACT §6 object: `inspections`, `findings`, `actions`, `pipeline`, `interventionQueue`, `charts`, `asOfDate`. The queue item carries `dueDate` and `daysUntilDue` from the database, and the route adds `dueBucket` (see `docs/journey-display-copy.md`) |
| `report_rows` | `p_tenant, p_dataset, `p_site`` | `p_dataset` in `inspections\|findings\|actions`; returns the SPEC S22 column set for that dataset, tenant-filtered. The function orders by code; the export route re-orders by the record's own date with the code only as a tiebreak, because a four-digit code (`INS-2026-1000`) sorts before a three-digit one |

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
| `202612150028_platform_identifier_resolution` | the id-or-name form of `platform_exception_create`, `platform_entitlement_patch`, `platform_operator_status`, `platform_invitation_set_status` (live definitions) |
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

1. **HSE access comes from `core.entitlement_grants` on module key `hse`, never from `core.tenant_entitlements`.**
   `core.tenant_entitlements` is the plan record the screens show and grants nothing, and the authorization model reads
   the grant table on the key `hse`, not `hse_core`. Provisioning writes both, and existing live `hse_core` rows were
   backfilled with the matching grant. `MODULE_KEYS` in `src/platform/dto.ts` lists the whole vocabulary the tables
   carry (`hse`, the five journey keys, `core`, `operations`) so no entitlement route refuses a key the database holds.
   The detail is in the entitlements section at the end.
2. **Effective capability comes only from role bindings or a permission profile.** `private.phase1_permission_allowed`
   does not read `iam.member_permissions`, so a per-member allow row written there opens nothing; the per-person rules
   that do count are the `iam.company_access_rules` rows the guard now asks about, and role/profile grants.

### `platform_operator_add` has a third answer

Besides `owner_only` and `email_exists`, the function raises `validation_failed` for an address with no `auth.users`
row: the database does not create identities, so that operator has to be invited first. The route answers it as its own
code, `operator_invitation_required` (409), in `src/platform/operators.service.ts` and in the journey error table of
`docs/api-contract-forms.md`, instead of a generic field error the UI would ask the user to retype.

### The inspection journey, proven end to end on the database side

The earlier caveat is closed. The database's own functional run walked the whole journey on local PostgreSQL 16 with the
repository's auth stubs: form from template, publish, start, save with a stale-revision refusal, then submit, which
produced two derived findings carrying their source question, section, answer and form revision.

**Where the remaining risk is:** that run was local PostgreSQL 16 with stubbed identities, not hosted TEST, and no live
PostgREST session was involved, so row-level security as PostgREST applies it is still unexercised. Every route here is
covered by mocked tests only; none has run against a hosted database.

Facts from that run that this API matches:

1. **Inspection status vocabulary** is `draft`, `queued`, `in_progress`, `completed`, plus the legacy review chain
   (`submitted`, `in_review`, `returned`, `approved`). A `completed` row always carries `submitted_at` and
   `completed_date`. The wire rule is unchanged: `submitted` and `approved` serialise as `completed`
   (`src/common/inspection-status.ts`), and the other values pass through as they are.
2. **Start and save bump the revision.** Start moves `draft` to `in_progress` with `revision = revision + 1`, and save
   bumps it again, but neither function returns the new value. Both routes therefore read it back from
   `api.v_inspections` and answer `revision` (`POST /v1/inspections` and `PUT /v1/inspections/:id/responses`), so a
   runner can save again without reloading the inspection first. A save that sends a stale value is refused with
   `stale_revision`.
3. **The findings a submit derives** get a code `FND-nnn` from a tenant-wide sequence starting at 201; the owner is the
   site lead, falling back to the acting inspector; the due date is the raised date plus 7 days; and the severity comes
   from the question's `suggestedSeverity`. This API does not compute any of that: it returns the ids and codes the
   database produced.

### The four platform mutations take an id or the identifier the screen shows

A platform operator works from what a person or a plan screen displays, so no route in this API asks for a membership,
entitlement, operator or invitation id when the screen already shows an email or a module key. Each of the four takes
exactly one of the two forms; the database refuses both or neither with `validation_failed`.

| Route | Forms |
|---|---|
| `POST /v1/platform/companies/:id/exceptions` | body `targetPersonId` (membership id) or `targetEmail` |
| `PATCH /v1/platform/companies/:id/entitlements/:entitlement` | the segment is an entitlement id or a module key (`hse`, `hazards_risk`, ...) |
| `PATCH /v1/platform/operators/:operator/status` | the segment is an operator id or the operator's email (URL-encoded) |
| `PATCH /v1/platform/invitations/:invitation` | the segment is an invitation id, or the recipient's email (URL-encoded) with `companyId` in the body |

Resolution stays inside the company being acted on, so an address from another company is `person_not_found` rather
than silently targeted, and a match that is still ambiguous is refused instead of guessed. Each refusal is its own code
with its own text, in `src/common/api-error.ts` and the journey error table of `docs/api-contract-forms.md`:
`person_not_found` and `ambiguous_person`, `entitlement_not_found` and `ambiguous_entitlement`, `operator_not_found` and
`ambiguous_operator`, `invitation_not_found` and `ambiguous_invitation`. The four `*_not_found` codes are 404 and the
four `ambiguous_*` codes are 409.

### Entitlements: which table grants HSE access

`core.entitlement_grants` on module key `hse` is the source of truth for HSE access
(`private.has_module_entitlement` reads it). `core.tenant_entitlements` is only the plan record the journey's screens
show; it grants nothing. Provisioning now writes both in one transaction, and every tenant whose live `hse_core` row
existed was backfilled with the matching `hse` grant, so a newly provisioned company genuinely has HSE access.

The plan table keys HSE as `hse_core` while the access grant is keyed `hse`, and `api.platform_entitlement_patch` is the
one place the two meet: it writes the plan row, then on `enabled` writes the matching grant (mapping `hse_core` to
`hse`, leaving every other module key as it is) if no live tenant-wide grant exists, and on any other state suspends the
tenant-wide grant for that module. Turning a module on therefore turns the access on in the same call, HSE included, and
turning it off suspends it.

This API never gates on either table: authorization is the database's, through the guard and the RPC guards. Its only
entitlement read is `api.v_company_entitlements`, the display view over the plan record, for the platform company
detail and the company module screen. `MODULE_KEYS` in `src/platform/dto.ts` lists the whole vocabulary those tables
carry (`hse`, the five journey keys, `core`, `operations`) so no route refuses a key the database holds, and
`POST /v1/platform/companies` answers the `grantId` it wrote.
