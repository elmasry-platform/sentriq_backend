-- permission-profile read policies: require the hse module entitlement wherever
-- a row involves hse permission keys, keeping the membership check intact.
-- The permission-profile tables are module-neutral (iam.permission_catalog
-- spans modules and profile mutations accept any catalog key), so the condition
-- is applied by content, not to whole tables:
--   - visibility is decided BY THE PROFILE: a profile is hse-bearing when at
--     least one of its versions, current or historical, contains at least one
--     hse key. An hse-bearing profile is invisible to tenants without the hse
--     entitlement, together with ALL of its versions (including versions that
--     carry no hse key themselves), ALL permission rows of those versions, and
--     any default pointing at any of those versions. Because every edit
--     creates a new version, a profile that once carried an hse key and whose
--     newest version is core-only stays fully hidden; a visible child never
--     has a hidden parent. This is the resulting rule, stated for the owner's
--     acceptance: a profile containing any hse key in any version is fully
--     invisible to tenants without the hse entitlement.
--   - profiles/versions/defaults with no hse keys stay visible under the
--     existing membership check only.
-- Mechanism notes:
--   1. private.has_module_entitlement cannot be called directly in a policy
--      expression: EXECUTE on it is revoked from authenticated
--      (20261122174225 202611190003_security_remediation: "revoke all on
--      function private.has_module_entitlement(uuid,text) from public,anon,
--      authenticated;"), so a direct call fails every read with 42501. The
--      helpers below wrap it in security-definer functions, the pattern the
--      other private.* policy functions use.
--   2. Every helper limits its set to the caller's own tenants (active
--      membership in an active tenant, the same predicate as
--      private.phase1_membership), so a direct call returns only data about
--      the caller's own tenants: the helpers are not cross-tenant oracles.
--      Inside the policy the limitation is redundant with the membership
--      conjunct, so policy meaning is unchanged.
--   3. The helpers are set-returning and the caller-tenant filter is an
--      uncorrelated subquery, so the planner materializes each set once per
--      query, reading only the caller's tenants' rows through the leading
--      column of the permission_profile_permission_key_unique index. The
--      policy side uses NOT EXISTS, which is NULL-safe and converts to a
--      hashed anti-join against the small materialized set; a measured
--      comparison at 1002 tenants / 102k permission rows is in the review
--      notes (a per-row definer probe and a platform-wide materialization
--      were both orders of magnitude slower).
--   4. The "contains an hse key" test runs as definer because an inline
--      subquery would read permission_profile_permissions under the querying
--      user's own row security and recurse into this very policy.
--   5. iam.permission_profile_permissions.permission_key references
--      iam.permission_catalog(permission_key) and permission_catalog.module_key
--      is NOT NULL, so a permission row with an unknown or module-less key
--      cannot exist; the catalog join cannot miss a row.
begin;

create or replace function private.caller_tenant_ids() returns setof uuid
language sql stable security definer set search_path='' as $$
  select m.tenant_id from iam.memberships m join core.tenants t on t.id=m.tenant_id
    where m.user_id=auth.uid() and m.status='active' and t.status='active'
$$;

create or replace function private.hse_entitled_tenant_ids() returns setof uuid
language sql stable security definer set search_path='' as $$
  select t.id from core.tenants t
    where t.id in (select private.caller_tenant_ids())
      and private.has_module_entitlement(t.id,'hse')
$$;

create or replace function private.hse_profile_version_ids() returns setof uuid
language sql stable security definer set search_path='' as $$
  -- ALL versions of hse-bearing profiles, not only versions carrying an hse
  -- key: children follow the profile, so a visible version never has a
  -- hidden parent.
  select v.id from iam.permission_profile_versions v
    where v.tenant_id in (select private.caller_tenant_ids())
      and v.profile_id in (select private.hse_profile_ids())
$$;

create or replace function private.hse_profile_ids() returns setof uuid
language sql stable security definer set search_path='' as $$
  -- a profile is hse-bearing when ANY of its versions, current or historical,
  -- carries at least one hse key.
  select distinct v.profile_id from iam.permission_profile_versions v
    join iam.permission_profile_permissions pp
      on pp.profile_version_id = v.id and pp.tenant_id = v.tenant_id
    join iam.permission_catalog pc on pc.permission_key = pp.permission_key
    where pc.module_key = 'hse'
      and v.tenant_id in (select private.caller_tenant_ids())
$$;

-- Default privileges already revoke EXECUTE on private functions from API
-- roles; revoke explicitly as well so the helpers cannot be called by
-- anonymous callers if defaults change.
revoke all on function private.caller_tenant_ids() from public, anon;
revoke all on function private.hse_entitled_tenant_ids() from public, anon;
revoke all on function private.hse_profile_version_ids() from public, anon;
revoke all on function private.hse_profile_ids() from public, anon;
-- Policy helpers are granted to authenticated the same way the existing
-- private.* policy functions are.
grant execute on function private.caller_tenant_ids() to authenticated;
grant execute on function private.hse_entitled_tenant_ids() to authenticated;
grant execute on function private.hse_profile_version_ids() to authenticated;
grant execute on function private.hse_profile_ids() to authenticated;

drop policy if exists permission_profile_permissions_read on iam.permission_profile_permissions;
drop policy if exists permission_profile_permissions_read_hse on iam.permission_profile_permissions;
drop policy if exists permission_profile_permissions_read_non_hse on iam.permission_profile_permissions;
create policy permission_profile_permissions_read on iam.permission_profile_permissions for select to authenticated using (
  private.phase1_membership(tenant_id) is not null
  and (tenant_id in (select e.tid from private.hse_entitled_tenant_ids() e(tid))
    or not exists (select 1 from private.hse_profile_version_ids() s(vid)
      where s.vid = permission_profile_permissions.profile_version_id)));

drop policy if exists permission_profiles_read on iam.permission_profiles;
create policy permission_profiles_read on iam.permission_profiles for select to authenticated using (
  private.phase1_membership(tenant_id) is not null
  and (tenant_id in (select e.tid from private.hse_entitled_tenant_ids() e(tid))
    or not exists (select 1 from private.hse_profile_ids() s(pid)
      where s.pid = permission_profiles.id)));

drop policy if exists permission_profile_versions_read on iam.permission_profile_versions;
create policy permission_profile_versions_read on iam.permission_profile_versions for select to authenticated using (
  private.phase1_membership(tenant_id) is not null
  and (tenant_id in (select e.tid from private.hse_entitled_tenant_ids() e(tid))
    or not exists (select 1 from private.hse_profile_ids() s(pid)
      where s.pid = permission_profile_versions.profile_id)));

drop policy if exists permission_profile_defaults_read on iam.permission_profile_defaults;
create policy permission_profile_defaults_read on iam.permission_profile_defaults for select to authenticated using (
  private.phase1_membership(tenant_id) is not null
  and (tenant_id in (select e.tid from private.hse_entitled_tenant_ids() e(tid))
    or not exists (select 1 from private.hse_profile_version_ids() s(vid)
      where s.vid = permission_profile_defaults.profile_version_id)));

commit;
