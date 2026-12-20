import { BadGatewayException, ForbiddenException } from '@nestjs/common';
import { CapabilitiesService, ENVELOPE_CAPABILITY_KEYS, PLATFORM_ENVELOPE_KEYS } from './capabilities.service';
import { CATALOGUE_RPC_TIMEOUT_MS, PostgrestError, PostgrestService } from '../supabase/postgrest.service';

const user = { id: 'user-1', email: 'u@example.com' };
const membershipRow = {
  id: 'user-1',
  membershipId: 'm-1',
  workspaceId: 't-1',
  displayName: 'User One',
  email: 'u@example.com',
  role: 'company_admin',
  status: 'active',
  siteIds: ['s-1'],
  membershipLevel: 'company_admin',
  functionalRoles: ['hse_inspector'],
};

function service(selectImpl: jest.Mock, rpcImpl: jest.Mock) {
  const postgrest = { select: selectImpl, rpc: rpcImpl, rpcSingle: rpcImpl } as unknown as PostgrestService;
  return new CapabilitiesService(postgrest);
}

describe('CapabilitiesService', () => {
  it('returns the membership profile for a member', async () => {
    const select = jest.fn().mockResolvedValue([membershipRow]);
    const rpc = jest.fn();
    const profile = await service(select, rpc).getCapabilities(user, 'tok', 't-1');
    expect(profile.membership).toEqual({
      id: 'm-1',
      level: 'company_admin',
      status: 'active',
      displayName: 'User One',
      siteIds: ['s-1'],
      functionalRoles: ['hse_inspector'],
    });
    expect(profile.entitlements).toBeNull();
    // The envelope now answers every contracted key beside the profile; nothing is allowed by an empty answer.
    expect(profile.items).toHaveLength(ENVELOPE_CAPABILITY_KEYS.length);
    expect(profile.items.every((i) => i.effective === 'denied' && i.reasonKey === 'unresolved')).toBe(true);
    expect(select).toHaveBeenCalledWith(
      'v_memberships',
      expect.objectContaining({ id: 'eq.user-1', workspaceId: 'eq.t-1' }),
      'tok',
    );
  });

  it('refuses a caller with no membership when the database refuses it', async () => {
    // The cross-tenant case: a signed-in user whose only membership is elsewhere. The view cannot tell that apart from
    // the platform owner who has entered, so the database is asked - and it answers 42501, which is the same 403.
    const rpc = jest.fn().mockRejectedValue(new PostgrestError(403, '42501', 'capability_denied'));
    await expect(service(jest.fn().mockResolvedValue([]), rpc).getCapabilities(user, 'tok', 't-1')).rejects.toMatchObject({
      status: 403,
      response: { code: 'capability_denied' },
    });
    expect(rpc).toHaveBeenCalled();
  });

  it('answers the platform owner who has entered the company, with no membership and the envelope the gate returned', async () => {
    // The owner holds no membership by design: the entry session is the grant, and api.my_capabilities is the thing
    // that reads it. This is the branch that lets the platform screen enter a company and see it, read-only.
    const rows = ENVELOPE_CAPABILITY_KEYS.map((key) => ({
      capability_key: key,
      effective: 'allowed',
      reason_key: 'platform_owner_read',
      scope_type: 'tenant',
    }));
    const rpc = jest.fn().mockResolvedValue(rows);
    const profile = await service(jest.fn().mockResolvedValue([]), rpc).getCapabilities(user, 'tok', 't-1');
    expect(profile.membership).toBeNull();
    expect(profile.entitlements).toBeNull();
    expect(profile.tenantId).toBe('t-1');
    expect(profile.items).toHaveLength(ENVELOPE_CAPABILITY_KEYS.length);
    expect(profile.items.every((i) => i.effective === 'allowed' && i.reasonKey === 'platform_owner_read')).toBe(true);
  });

  it('refuses a suspended membership the same way, and never calls the function for it', async () => {
    const rpc = jest.fn();
    await expect(
      service(jest.fn().mockResolvedValue([{ ...membershipRow, status: 'suspended' }]), rpc).getCapabilities(user, 'tok', 't-1'),
    ).rejects.toMatchObject({ status: 403, response: { code: 'capability_denied' } });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('refuses a platform subowner who is not the owner, even with no membership to fail on', async () => {
    // A subowner is a platform operator too, and holds no membership either. The entry gate names the owner alone, so
    // the database refuses it exactly as it refuses a stranger: this branch must not become a door for rank.
    const rpc = jest.fn().mockRejectedValue(new PostgrestError(403, '42501', 'capability_denied'));
    await expect(service(jest.fn().mockResolvedValue([]), rpc).getCapabilities(user, 'tok', 't-1')).rejects.toMatchObject({
      status: 403,
      response: { code: 'capability_denied' },
    });
  });

  it('loads entitlements only for an active superadmin', async () => {
    const select = jest
      .fn()
      .mockResolvedValue([{ ...membershipRow, membershipLevel: 'company_superadmin' }]);
    const rpc = jest.fn().mockResolvedValue([{ entitlement_kind: 'module', entitlement_key: 'hse', entitled: true }]);
    const profile = await service(select, rpc).getCapabilities(user, 'tok', 't-1');
    expect(rpc).toHaveBeenCalledWith('list_my_entitlements', { p_tenant_id: 't-1' }, 'tok');
    expect(profile.entitlements).toHaveLength(1);
  });

  it('tolerates a 42501 entitlement rejection', async () => {
    const select = jest
      .fn()
      .mockResolvedValue([{ ...membershipRow, membershipLevel: 'company_superadmin' }]);
    const rpc = jest
      .fn()
      .mockImplementation(async (fn: string) => {
        if (fn === 'list_my_entitlements') throw new PostgrestError(400, '42501', 'active_company_superadmin_required');
        return [];
      });
    const profile = await service(select, rpc).getCapabilities(user, 'tok', 't-1');
    expect(profile.entitlements).toBeNull();
  });

  it('maps PostgREST failures to 502 without internals', async () => {
    const select = jest.fn().mockRejectedValue(new PostgrestError(400, 'PGRST106', 'Invalid schema: api'));
    await expect(service(select, jest.fn()).getCapabilities(user, 'tok', 't-1')).rejects.toBeInstanceOf(
      BadGatewayException,
    );
    await expect(service(select, jest.fn()).getCapabilities(user, 'tok', 't-1')).rejects.toThrow(
      'database_error',
    );
  });

  it('answers the contracted envelope from api.my_capabilities, narrowed to the keys the UI checks', async () => {
    const select = jest.fn().mockResolvedValue([membershipRow]);
    const rpc = jest.fn().mockResolvedValue([
      { capability_key: 'hse.inspections.create', effective: 'allowed', reason_key: 'inherited_allow', scope_type: 'company', scope_detail: null, explicit_deny_reason: null },
      { capability_key: 'hse.dashboard.read', effective: 'allowed', reason_key: 'explicit_allow', scope_type: 'company', scope_detail: null, explicit_deny_reason: null },
      { capability_key: 'hse.actions.close_review.critical', effective: 'denied', reason_key: 'explicit_deny', scope_type: 'company', scope_detail: null, explicit_deny_reason: 'Only the HSE manager closes a critical action' },
      { capability_key: 'core.workspace.access', effective: 'denied', reason_key: 'inherited_deny', scope_type: 'company', scope_detail: null, explicit_deny_reason: null },
      // Catalogue-wide answer: a key the UI never asks about must not reach the response.
      { capability_key: 'catalogue.only.key', effective: 'allowed', reason_key: 'explicit_allow', scope_type: 'company', scope_detail: null, explicit_deny_reason: null },
    ]);
    const profile = await service(select, rpc).getCapabilities(user, 'tok', 't-1');

    expect(rpc).toHaveBeenCalledWith(
      'my_capabilities',
      { p_tenant: 't-1', p_site_id: null, p_org_unit_id: null, p_task_kind: null, p_task_id: null },
      'tok',
      CATALOGUE_RPC_TIMEOUT_MS,
    );
    expect(rpc.mock.calls.some(([fn]) => fn !== 'my_capabilities')).toBe(false);
    expect(profile.items).toHaveLength(ENVELOPE_CAPABILITY_KEYS.length);
    expect(profile.items.map((i) => i.capabilityKey)).not.toContain('catalogue.only.key');
    for (const item of profile.items) {
      expect(Object.keys(item).sort()).toEqual(
        ['capabilityKey', 'effective', 'explicitDenyReason', 'reasonKey', 'scopeDetail', 'scopeType'],
      );
      expect(['allowed', 'denied', 'expired']).toContain(item.effective);
    }
    // An allowed key.
    expect(profile.items.find((i) => i.capabilityKey === 'hse.inspections.create')).toEqual({
      capabilityKey: 'hse.inspections.create',
      effective: 'allowed',
      reasonKey: 'inherited_allow',
      scopeType: 'company',
      scopeDetail: null,
      explicitDenyReason: null,
    });
    // A denied key, carrying the reason the rule row recorded.
    expect(profile.items.find((i) => i.capabilityKey === 'hse.actions.close_review.critical')).toEqual(
      expect.objectContaining({
        effective: 'denied',
        reasonKey: 'explicit_deny',
        explicitDenyReason: 'Only the HSE manager closes a critical action',
      }),
    );
    // A key the function did not answer at all: denied, and labelled unresolved rather than dropped.
    expect(profile.items.find((i) => i.capabilityKey === 'iam.access_rules.manage')).toEqual({
      capabilityKey: 'iam.access_rules.manage',
      effective: 'denied',
      reasonKey: 'unresolved',
      scopeType: null,
      scopeDetail: null,
      explicitDenyReason: null,
    });
  });

  it('reports an expired rule as expired rather than a plain denial', async () => {
    const rpc = jest.fn().mockResolvedValue([
      { capability_key: 'core.workspace.access', effective: 'expired', reason_key: 'expired', scope_type: 'company', scope_detail: null, explicit_deny_reason: null },
    ]);
    const profile = await service(jest.fn().mockResolvedValue([membershipRow]), rpc).getCapabilities(user, 'tok', 't-1');
    expect(profile.items.find((i) => i.capabilityKey === 'core.workspace.access')).toEqual(
      expect.objectContaining({ effective: 'expired', reasonKey: 'expired' }),
    );
    expect(profile.items.filter((i) => i.effective === 'expired')).toHaveLength(1);
  });

  it('passes the site through when a screen asks for site-scoped decisions', async () => {
    const rpc = jest.fn().mockResolvedValue([]);
    await service(jest.fn().mockResolvedValue([membershipRow]), rpc).getCapabilities(user, 'tok', 't-1', { siteId: 's-9' });
    expect(rpc).toHaveBeenCalledWith(
      'my_capabilities',
      { p_tenant: 't-1', p_site_id: 's-9', p_org_unit_id: null, p_task_kind: null, p_task_id: null },
      'tok',
      CATALOGUE_RPC_TIMEOUT_MS,
    );
  });

  it('keeps a closed door closed: 42501 is a 403, not an empty capability list', async () => {
    const rpc = jest.fn().mockRejectedValue(new PostgrestError(403, '42501', 'capability_denied'));
    await expect(
      service(jest.fn().mockResolvedValue([membershipRow]), rpc).getCapabilities(user, 'tok', 't-1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('treats a 403 without the SQLSTATE in the body as the same closed door', async () => {
    const rpc = jest.fn().mockRejectedValue(new PostgrestError(403, undefined, 'permission denied'));
    await expect(
      service(jest.fn().mockResolvedValue([membershipRow]), rpc).getCapabilities(user, 'tok', 't-1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('denies every key when api.my_capabilities does not answer, instead of failing the request', async () => {
    const rpc = jest.fn().mockRejectedValue(new PostgrestError(404, 'PGRST202', 'Could not find the function'));
    const profile = await service(jest.fn().mockResolvedValue([membershipRow]), rpc).getCapabilities(user, 'tok', 't-1');
    expect(profile.items).toHaveLength(ENVELOPE_CAPABILITY_KEYS.length);
    expect(profile.items.every((i) => i.effective === 'denied' && i.reasonKey === 'unresolved')).toBe(true);
  });

  it('never reads a decision out of a column the function did not contract', async () => {
    // The shape api.my_capabilities carried before the reshape: can_read/can_write and no effective decision.
    const rpc = jest.fn().mockResolvedValue([
      { capability_key: 'hse.inspections.create', module_key: 'hse', label: 'Create inspections', enabled: true, can_read: true, can_write: true },
    ]);
    const profile = await service(jest.fn().mockResolvedValue([membershipRow]), rpc).getCapabilities(user, 'tok', 't-1');
    expect(profile.items.every((i) => i.effective === 'denied' && i.reasonKey === 'unresolved')).toBe(true);
  });

  it('passes authorize arguments through and normalizes the boolean', async () => {
    const rpc = jest.fn().mockResolvedValue(true);
    const result = await service(jest.fn(), rpc).authorize('tok', {
      tenantId: 't-1',
      permissionKey: 'hse.inspections',
      action: 'read',
    });
    expect(rpc).toHaveBeenCalledWith(
      'authorize',
      {
        p_tenant_id: 't-1',
        p_permission_key: 'hse.inspections',
        p_action: 'read',
        p_site_id: null,
        p_org_unit_id: null,
        p_task_kind: null,
        p_task_id: null,
      },
      'tok',
    );
    expect(result).toEqual({ allowed: true });
  });

  it('treats a non-true authorize result as denied', async () => {
    const rpc = jest.fn().mockResolvedValue(false);
    const result = await service(jest.fn(), rpc).authorize('tok', {
      tenantId: 't-1',
      permissionKey: 'hse.inspections',
      action: 'write',
    });
    expect(result).toEqual({ allowed: false });
  });

  it('answers the platform envelope without a company, from the tenantless RPC', async () => {
    const rpc = jest.fn().mockResolvedValue([
      { capability_key: 'platform.invitations.manage', effective: 'allowed', reason_key: 'platform_operator', scope_type: 'platform', can_write: true },
      { capability_key: 'platform.operators.manage', effective: 'denied', reason_key: 'no_grant' },
    ]);
    const profile = await service(jest.fn(), rpc).getPlatformCapabilities(user, 'tok');
    expect(rpc).toHaveBeenCalledWith('my_platform_capabilities', {}, 'tok');
    expect(profile.tenantId).toBeNull();
    expect(profile.membership).toBeNull();
    expect(profile.delegatedSiteIds).toEqual([]);
    expect(profile.items).toHaveLength(PLATFORM_ENVELOPE_KEYS.length);
    expect(profile.items.find((i) => i.capabilityKey === 'platform.invitations.manage')?.effective).toBe('allowed');
    expect(profile.items.find((i) => i.capabilityKey === 'platform.operators.manage')?.effective).toBe('denied');
  });

  it('a caller with no operator row is refused, not given an empty platform envelope', async () => {
    const rpc = jest.fn().mockRejectedValue(new PostgrestError(403, '42501', 'capability_denied'));
    await expect(service(jest.fn(), rpc).getPlatformCapabilities(user, 'tok')).rejects.toBeInstanceOf(ForbiddenException);
  });
});
