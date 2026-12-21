-- Live catalog check for every callable api view and RPC in src/db-contract.ts (Backend + Evidence Worker).
-- Read-only: queries pg_catalog only, writes nothing, creates no session.
-- Run with: DATABASE_URL=... node scripts/check-db-contract.mjs (or node scripts/check-db-contract.mjs --static)

with expected(kind, caller, name, expected_args, required_grant, expected_security, migration) as (
  values
    -- IAM / Capabilities (Backend)
    ('view', 'backend', 'v_memberships',                    null, 'authenticated',           'security_invoker', 'earlier'),
    ('view', 'backend', 'v_sites',                          null, 'authenticated',           'security_invoker', 'earlier (M0001)'),
    ('rpc',  'backend', 'list_my_entitlements',             'p_tenant_id', 'authenticated',  'security_definer', 'earlier'),
    ('rpc',  'backend', 'authorize',                        'p_tenant_id,p_permission_key,p_action,p_site_id,p_org_unit_id,p_task_kind,p_task_id', 'authenticated', 'security_definer', 'earlier'),
    ('rpc',  'backend', 'route_authorize',                  'p_tenant,p_membership,p_capability,p_action', 'authenticated', 'security_definer', '202612180097'),
    ('rpc',  'backend', 'my_capabilities',                  'p_tenant,p_site_id,p_org_unit_id,p_task_kind,p_task_id', 'authenticated',  'security_definer', '202612150053'),
    ('rpc',  'backend', 'list_permission_catalog',          '', 'authenticated',  'security_definer', '202611250041'),
    ('rpc',  'backend', 'can_list_inspections',             'p_tenant_id,p_site_id', 'authenticated',  'security_definer', '093'),

    -- Forms (Backend)
    ('view', 'backend', 'v_forms',                          null, 'authenticated',           'security_invoker', '058'),
    ('view', 'backend', 'v_form_versions',                  null, 'authenticated',           'security_invoker', '058'),
    ('rpc',  'backend', 'form_validate',                    'p_tenant_id,p_title,p_languages,p_definition', 'authenticated', 'security_invoker', '058'),
    ('rpc',  'backend', 'form_create_draft',                'p_tenant_id,p_title,p_category,p_definition,p_languages', 'authenticated', 'security_invoker', '058'),
    ('rpc',  'backend', 'form_save_draft',                  'p_id,p_expected_revision,p_title,p_category,p_definition,p_languages', 'authenticated', 'security_invoker', '058'),
    ('rpc',  'backend', 'form_submit_for_approval',         'p_id,p_expected_revision,p_change_note', 'authenticated', 'security_invoker', '058'),
    ('rpc',  'backend', 'form_return_to_draft',             'p_id,p_expected_revision,p_reason', 'authenticated', 'security_invoker', '058'),
    ('rpc',  'backend', 'form_approve_publish',             'p_id,p_expected_revision', 'authenticated', 'security_invoker', '058'),
    ('rpc',  'backend', 'form_set_status',                  'p_id,p_expected_revision,p_status,p_reason', 'authenticated', 'security_invoker', '058'),
    ('rpc',  'backend', 'form_clone',                       'p_id,p_title', 'authenticated', 'security_invoker', '058'),
    ('rpc',  'backend', 'form_version_get',                 'p_template_id,p_version', 'authenticated', 'security_invoker', '058'),
    ('rpc',  'backend', 'form_compare_versions',            'p_id,p_from,p_to', 'authenticated', 'security_invoker', '058'),

    -- Inspections & Reviews (Backend)
    ('view', 'backend', 'v_inspections',                    null, 'authenticated',           'security_invoker', 'earlier (M0001)'),
    ('view', 'backend', 'v_inspection_reviews',             null, 'authenticated',           'security_invoker', 'earlier (M0001)'),
    ('view', 'backend', 'v_findings',                       null, 'authenticated',           'security_invoker', 'earlier (M0001)'),
    ('view', 'backend', 'v_actions',                        null, 'authenticated',           'security_invoker', '202611190001'),
    ('view', 'backend', 'v_action_updates',                 null, 'authenticated',           'security_invoker', '202611190001'),
    ('view', 'backend', 'v_review_queue',                   null, 'authenticated',           'security_invoker', '070 (local draft)'),
    ('view', 'backend', 'v_inspection_history',             null, 'authenticated',           'security_invoker', '062 (M04)'),
    ('rpc',  'backend', 'member_display_names',              'p_tenant,p_memberships', 'authenticated',    'security_definer', '202612200024'),
    ('rpc',  'backend', 'inspection_sync',                  'p_ops', 'authenticated',        'security_invoker', '061 (M03)'),
    ('rpc',  'backend', 'inspection_review_decide',         'p_id,p_expected_revision,p_decision,p_reason,p_flagged_question_ids', 'authenticated', 'security_definer', '062 (M04)'),
    ('rpc',  'backend', 'inspection_resubmit',              'p_id,p_expected_revision,p_reply', 'authenticated', 'security_invoker', '062 (M04)'),
    ('rpc',  'backend', 'inspection_reassign',              'p_id,p_expected_revision,p_membership_id', 'authenticated', 'security_definer', '062 (M04)'),

    -- Evidence (Backend)
    ('view', 'backend', 'v_evidence',                       null, 'authenticated',           'security_invoker', '081'),
    ('rpc',  'backend', 'evidence_create_intent',           'p_tenant_id,p_linked_type,p_linked_id,p_file_name,p_mime_type,p_size_bytes,p_original_sha256,p_supersedes,p_client_request_id', 'authenticated', 'security_definer', '063 (M05)'),
    ('rpc',  'backend', 'evidence_confirm',                 'p_tenant_id,p_evidence_id,p_sha256', 'authenticated', 'security_definer', '063 (M05)'),
    ('rpc',  'backend', 'evidence_get_status',              'p_tenant_id,p_evidence_id', 'authenticated', 'security_definer', '084'),
    ('rpc',  'backend', 'evidence_get_download',            'p_tenant_id,p_evidence_id', 'authenticated', 'security_definer', '063 (M05)'),
    ('rpc',  'backend', 'evidence_discard',                 'p_tenant_id,p_evidence_id', 'authenticated', 'security_definer', '068'),
    ('rpc',  'backend', 'evidence_usage',                   'p_tenant_id,p_linked_type,p_linked_id,p_supersedes', 'authenticated', 'security_definer', 'none yet'),
    ('rpc',  'backend', 'evidence_get_pending',             'p_tenant_id,p_evidence_id', 'authenticated', 'security_definer', 'DE draft 083'),

    -- Evidence Worker RPCs (Worker)
    ('rpc',  'worker',  'evidence_worker_pending_scans',    'p_limit', 'sentriq_evidence_worker', 'security_definer', '084'),
    ('rpc',  'worker',  'evidence_worker_report_scan',      'p_tenant_id,p_evidence_id,p_state,p_sha256,p_size_bytes,p_detected_mime,p_object_id,p_object_etag', 'sentriq_evidence_worker', 'security_definer', '084'),
    ('rpc',  'worker',  'evidence_worker_quarantine',       'p_limit', 'sentriq_evidence_worker', 'security_definer', '085'),
    ('rpc',  'worker',  'evidence_worker_quarantine_done',  'p_evidence_ids', 'sentriq_evidence_worker', 'security_definer', '085'),
    ('rpc',  'worker',  'evidence_worker_cleanup',          'p_dry_run,p_limit', 'sentriq_evidence_worker', 'security_definer', '085'),
    ('rpc',  'worker',  'evidence_worker_cleanup_done',     'p_evidence_ids', 'sentriq_evidence_worker', 'security_definer', '085'),

    -- Schedules (Backend)
    ('view', 'backend', 'v_schedules',                      null, 'authenticated',           'security_invoker', '069 (local draft)'),
    ('view', 'backend', 'v_occurrences',                    null, 'authenticated',           'security_invoker', '069 (local draft)'),
    ('rpc',  'backend', 'schedule_create',                  'p_tenant_id,p_site_id,p_template_id,p_title,p_frequency,p_interval,p_start_date,p_end_date,p_timezone,p_due_after_days,p_inspector_membership_id,p_reviewer_membership_id', 'authenticated', 'security_definer', '069 (local draft)'),
    ('rpc',  'backend', 'schedule_cancel',                  'p_id,p_expected_revision,p_reason', 'authenticated', 'security_definer', '069 (local draft)'),
    ('rpc',  'backend', 'schedule_reassign',                'p_id,p_expected_revision,p_membership_id', 'authenticated', 'security_definer', '069 (local draft)'),
    ('rpc',  'backend', 'schedule_upgrade',                 'p_id,p_expected_revision', 'authenticated', 'security_definer', '069 (local draft)'),

    -- Findings and corrective actions (Backend)
    ('rpc',  'backend', 'action_create',                    'p_tenant_id,p_finding_id,p_owner_membership_id,p_title,p_description,p_priority,p_response_due_at,p_plan_due_at,p_closure_due_at', 'authenticated', 'security_definer', '202612050004'),
    ('rpc',  'backend', 'action_update',                    'p_tenant_id,p_action_id,p_expected_revision,p_status,p_owner_membership_id,p_response_due_at,p_plan_due_at,p_closure_due_at', 'authenticated', 'security_definer', '202612050004'),
    ('rpc',  'backend', 'action_comment',                   'p_tenant_id,p_action_id,p_comment', 'authenticated', 'security_definer', '202612050004'),

    -- Dashboard and reports (Backend). SECURITY INVOKER, so the caller's own policies decide the numbers.
    ('rpc',  'backend', 'dashboard_summary',                'p_tenant_id', 'authenticated', 'security_invoker', '202612050006/0007'),
    ('rpc',  'backend', 'report_findings',                  'p_tenant_id,p_site_id,p_from,p_to', 'authenticated', 'security_invoker', '202612050006'),
    ('rpc',  'backend', 'report_actions',                   'p_tenant_id,p_site_id,p_from,p_to', 'authenticated', 'security_invoker', '202612050006')

    -- New journey surface (CONTRACT.md §2-§6). Created by the database PR written from SCHEMA.md; PENDING until it lands.
    ('view', 'backend', 'v_my_tenants',                                            null, 'authenticated',           'security_invoker', '202612150001-017'),
    ('view', 'backend', 'v_platform_operators',                                    null, 'authenticated',           'security_invoker', '202612150001-017'),
    ('view', 'backend', 'v_platform_audit_events',                                null, 'authenticated',           'security_definer', '202612200020'),
    ('view', 'backend', 'v_platform_company_names',                                 null, 'authenticated',           'security_definer', '202612200022'),
    ('view', 'backend', 'v_company_entitlements',                                  null, 'authenticated',           'security_invoker', '202612150001-017'),
    ('view', 'backend', 'v_superadmin_exceptions',                                 null, 'authenticated',           'security_invoker', '202612150001-017'),
    ('view', 'backend', 'v_org_units',                                             null, 'authenticated',           'security_invoker', '202612150001-017'),
    ('view', 'backend', 'v_people',                                                null, 'authenticated',           'security_invoker', '202612150001-017'),
    ('view', 'backend', 'v_engagements',                                           null, 'authenticated',           'security_invoker', '202612150001-017'),
    ('view', 'backend', 'v_engagement_notes',                                      null, 'authenticated',           'security_invoker', '202612150001-017'),
    ('view', 'backend', 'v_company_access_rules',                                  null, 'authenticated',           'security_invoker', '202612150001-017'),
    ('view', 'backend', 'v_company_invitations',                                   null, 'authenticated',           'security_invoker', '202612150001-017'),
    ('view', 'backend', 'v_library_templates',                                     null, 'authenticated',           'security_invoker', '202612150001-017'),
    ('view', 'backend', 'v_record_timeline',                                       null, 'authenticated',           'security_invoker', '202612150001-017'),
    ('rpc',  'backend', 'platform_company_provision',                              'p_name,p_name_ar,p_code,p_industry,p_region,p_superadmin_name,p_superadmin_email,p_client_request_id', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'platform_company_update',                                 'p_tenant,p_name,p_name_ar,p_industry,p_region,p_profile_complete', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'platform_company_status',                                 'p_tenant,p_status,p_reason', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'platform_enter_company',       'p_tenant', 'authenticated', 'security_definer', '202612180099'),
    ('rpc',  'backend', 'platform_entitlement_patch',        'p_tenant,p_entitlement,p_state,p_duration_days,p_expires_date,p_module_key', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'platform_exception_create',         'p_tenant,p_target_person,p_capability_name,p_rationale,p_expires_date,p_target_email', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'platform_operator_roster',                                'p_limit,p_offset', 'authenticated', 'security_definer', '202612150058'),
    ('rpc',  'backend', 'platform_operator_add',                                   'p_name,p_email', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'platform_operator_status',          'p_operator,p_status,p_operator_email', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'platform_invitation_issue',                               'p_recipient_name,p_email,p_tenant,p_role_scope,p_client_request_id', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'platform_invitation_link',     'p_invitation', 'authenticated', 'security_definer', '202612180101'),
    ('rpc',  'backend', 'platform_list_companies',                                 'p_limit,p_offset', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'platform_list_invitations',                               'p_limit,p_offset', 'authenticated', 'security_definer', '202612150059'),
    ('rpc',  'backend', 'my_platform_capabilities',                                '', 'authenticated', 'security_definer', '202612150062'),
    ('rpc',  'backend', 'platform_invitation_set_status',    'p_invitation,p_status,p_email,p_tenant', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'site_create',                                             'p_tenant_id,p_name,p_name_ar,p_code,p_location,p_location_ar,p_site_lead_name,p_status', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'site_update',                                             'p_tenant_id,p_site_id,p_name,p_name_ar,p_code,p_location,p_location_ar,p_site_lead_name,p_status', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'org_unit_create',                                         'p_tenant_id,p_code,p_name,p_name_ar,p_description,p_description_ar,p_site_ids', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'org_unit_update',                                         'p_tenant_id,p_org_unit_id,p_code,p_name,p_name_ar,p_description,p_description_ar,p_site_ids', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'org_unit_set_sites',                                      'p_tenant_id,p_org_unit_id,p_site_ids', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'person_create',                                           'p_tenant_id,p_badge_code,p_name,p_name_ar,p_email,p_job_title,p_job_title_ar,p_membership_role,p_primary_site_id', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'person_set_status',                                       'p_tenant_id,p_person_id,p_status', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'engagement_create',                                       'p_tenant_id,p_person_id,p_engagement_type,p_is_primary,p_site_id,p_org_unit_id,p_contractor_company,p_requires_internal_supervisor,p_internal_supervisor_id,p_start_date,p_end_date', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'engagement_update',                                       'p_tenant_id,p_engagement_id,p_expected_revision,p_engagement_type,p_is_primary,p_site_id,p_org_unit_id,p_contractor_company,p_requires_internal_supervisor,p_internal_supervisor_id,p_start_date,p_end_date,p_status', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'engagement_note_add',                                     'p_tenant_id,p_engagement_id,p_text', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'company_access_rule_set',                                'p_tenant_id,p_person_id,p_capability_key,p_scope_type,p_scope_id,p_rule,p_reason,p_expires_at', 'authenticated', 'security_definer', '202612180112'),
    ('rpc',  'backend', 'company_invitation_create',                               'p_tenant_id,p_recipient_name,p_email,p_role_label,p_site_scope', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'company_invitation_resend',                               'p_tenant_id,p_invitation', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'hse_form_from_template',                                  'p_tenant,p_template,p_title_en,p_title_ar', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'hse_form_publish',                                        'p_form,p_revision', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'hse_finding_set_status',                                  'p_finding,p_status,p_note,p_revision', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'hse_action_create',                                       'p_finding,p_title_en,p_title_ar,p_scope_en,p_priority,p_assignee,p_reviewer,p_due_date', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'hse_action_transition',                                   'p_action,p_to,p_note,p_reason,p_attach_evidence,p_revision', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'hse_inspection_start',                                    'p_tenant,p_form,p_site,p_facility_area,p_inspector,p_title_en', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'hse_inspection_save_responses',                           'p_inspection,p_responses,p_revision', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'hse_inspection_submit',                                   'p_inspection,p_responses,p_revision', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'hse_dashboard_company_home',                              'p_tenant', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'hse_dashboard_overview',                                  'p_tenant,p_site', 'authenticated', 'security_definer', '202612150001-017'),
    ('rpc',  'backend', 'report_rows',                                             'p_tenant,p_dataset,p_site', 'authenticated', 'security_definer', '202612150001-017'),
),
found_views as (
  select
    c.relname as name,
    coalesce('security_invoker=true' = any(c.reloptions), false) as security_invoker_ok,
    has_table_privilege('authenticated', c.oid, 'SELECT') as grant_ok
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'api' and c.relkind = 'v'
),
found_rpcs as (
  select
    p.proname as name,
    pg_get_function_identity_arguments(p.oid) as args,
    array_to_string(p.proargnames[1:coalesce(array_length(p.proargtypes, 1), 0)], ',') as arg_names,
    case when p.prosecdef then 'security_definer' else 'security_invoker' end as actual_security,
    has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
    case
      when exists (select 1 from pg_roles where rolname = 'sentriq_evidence_worker')
      then has_function_privilege('sentriq_evidence_worker', p.oid, 'EXECUTE')
      else false
    end as worker_exec
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'api'
)
select
  e.kind,
  e.caller,
  e.name,
  e.migration,
  case
    when e.kind = 'view' and v.name is not null then 'PRESENT'
    when e.kind = 'rpc'  and r.name is not null then 'PRESENT'
    else 'MISSING'
  end as status,
  case
    when e.kind = 'view' and v.name is not null then
      case when v.security_invoker_ok and v.grant_ok then 'VERIFIED' else 'DRIFT' end
    when e.kind = 'rpc' and r.name is not null then
      case
        when (e.expected_args is null or r.arg_names = e.expected_args)
         and (e.expected_security = 'unverified' or r.actual_security = e.expected_security)
         and (e.required_grant = 'authenticated' and r.auth_exec or e.required_grant = 'sentriq_evidence_worker' and r.worker_exec)
        then 'VERIFIED'
        else 'DRIFT'
      end
    else 'UNVERIFIED'
  end as verification,
  coalesce(r.args, '') as signature
from expected e
left join found_views v on e.kind = 'view' and v.name = e.name
left join found_rpcs  r on e.kind = 'rpc'  and r.name = e.name
order by status, e.caller, e.migration, e.name;
