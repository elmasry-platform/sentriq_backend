-- inspections_read: stop an inspector seeing drafts they did not create or that
-- are not assigned to them, keeping the broader role permissions intact.
-- Non-draft rows keep the original five branches unchanged. Draft rows are
-- visible only to the row's owning inspector (inspector_membership_id matches
-- the caller's membership, via an existing read/create path) or a tenant
-- manager. Platform operators cannot read drafts through this table: the
-- RESTRICTIVE policy platform_company_read_audit_boundary (202611250025)
-- blocks is_platform_operator() at RLS on this table, so operators read through
-- the security-definer api.platform_read_company instead; an operator branch
-- here would be dead code and is deliberately absent.
--
-- Edge cases declared for review (measured before apply with a read-only count
-- on TEST, proposed separately, not run here):
--  - a draft whose inspector_membership_id is null, and a draft whose owner has
--    since lost the read and create grants, is invisible to everyone except
--    tenant managers. The count to run: drafts with null inspector_membership_id,
--    and drafts whose inspector membership has no remaining can_read/can_write
--    grant on hse.inspections.read or hse.inspections.create.
--
-- Scope and side effects of this FOR SELECT policy:
--  - It governs SELECT and the rows readable through INSERT/UPDATE/DELETE
--    ... RETURNING on hse.inspections. UPDATE row access is governed by the
--    separate inspections_update policy (20261122174252
--    202611240001_legacy_hse_authorization_refactor, unchanged here); there is
--    no DELETE policy for authenticated, so direct deletes stay denied.
--  - Write-path consequence: both inspections_update paths (can_manage_tenant
--    + create-write, or own inspector membership + create-write) also satisfy
--    the new draft read branch, and inspections_insert requires the same
--    manage-or-own-membership condition plus create-write, so no actor who can
--    write a draft loses read-back through RETURNING. Creating a draft for
--    another membership is already blocked by private.guard_inspection_insert
--    unless the actor is a tenant manager, and the manager path keeps read
--    access. The change is therefore read-only in effect.
-- Access paths and how they interact with this policy (verified against the
-- migration files for 202611250057..202611250101):
--  - api.v_inspections is security_invoker (recreated by 202611250074 and
--    202611250092, invoker flag kept both times): reads run as the querying
--    user, so the policy applies. GET /v1/inspections and
--    GET /v1/inspections/review-queue forward the caller's JWT to PostgREST
--    views, so they are subject to this policy.
--  - api.v_review_queue (202611250070, recreated by 202611250078) is
--    security_invoker AND filters status in ('submitted','in_review'), so it
--    never lists drafts at all; no change needed there.
--  - POST /v1/inspections/sync calls api.inspection_sync with the caller's JWT;
--    that function is security INVOKER (202611250061, recreated 202611250067),
--    so its reads and writes of hse.inspections run under RLS. Its draft
--    updates require the caller to pass inspections_update, whose two paths
--    keep read access under this policy.
--  - api.can_list_inspections (202611250093) and
--    api.is_assigned_only_inspection_reader (202611250101) are security-definer
--    boolean helpers about the caller's own grants; they return no row data.
--  - KNOWN REMAINING EXPOSURE, outside this migration's reach:
--    private.assigned_inspection_ids (202611250100) is security definer and
--    granted to authenticated; it returns id + updated_at of inspections -
--    including drafts - where the caller holds an active task_assignments row,
--    bypassing this policy. api.list_assigned_inspections re-reads the rows as
--    the caller (invoker), so row CONTENT still requires this policy, but the
--    helper alone leaks the existence, id and updated_at of an assigned draft.
--    Closing that needs a change to 202611250100's function (add the same
--    draft condition or revoke direct EXECUTE), which is a separate approval.
--  - api.platform_read_company (security definer, platform-operator only) reads
--    this table by design outside RLS.
begin;

drop policy if exists inspections_read on hse.inspections;
create policy inspections_read on hse.inspections for select to authenticated using (
  (status is distinct from 'draft' and (
    private.can_access_hse(tenant_id,'hse.inspections.read',site_id)
    or private.can_access_hse(tenant_id,'hse.inspections.review',site_id,false,'review',id)
    or private.can_access_hse(tenant_id,'hse.inspections.review.'||coalesce(current_stage,'reviewer_1'),site_id,false,'review',id)
    or (inspector_membership_id=private.current_membership_id(tenant_id)
      and private.can_access_hse(tenant_id,'hse.inspections.create',site_id,false))
    or private.can_access_hse(tenant_id,'hse.inspections.create',site_id,false,'inspection',id)))
  or (status = 'draft' and (
    (inspector_membership_id=private.current_membership_id(tenant_id) and (
      private.can_access_hse(tenant_id,'hse.inspections.read',site_id)
      or private.can_access_hse(tenant_id,'hse.inspections.create',site_id,true)
      or private.can_access_hse(tenant_id,'hse.inspections.create',site_id,false,'inspection',id)))
    or private.can_manage_tenant(tenant_id)))
);

commit;
