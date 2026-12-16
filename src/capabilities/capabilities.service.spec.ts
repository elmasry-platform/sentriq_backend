import { BadGatewayException } from '@nestjs/common';
import { CapabilitiesService, ENVELOPE_CAPABILITY_KEYS } from './capabilities.service';
import { PostgrestError, PostgrestService } from '../supabase/postgrest.service';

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
  const postgrest = { select: selectImpl, rpc: rpcImpl } as unknown as PostgrestService;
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
    expect(profile.items.every((i) => i.effective === 'denied')).toBe(true);
    expect(select).toHaveBeenCalledWith(
      'v_memberships',
      expect.objectContaining({ id: 'eq.user-1', workspaceId: 'eq.t-1' }),
      'tok',
    );
  });

  it('returns a null membership for a non-member', async () => {
    const profile = await service(jest.fn().mockResolvedValue([]), jest.fn()).getCapabilities(user, 'tok', 't-1');
    expect(profile.membership).toBeNull();
    expect(profile.user.id).toBe('user-1');
    expect(profile.items).toEqual([]);
    expect(profile.delegatedSiteIds).toEqual([]);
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
    const rpc = jest.fn().mockRejectedValue(new PostgrestError(400, '42501', 'active_company_superadmin_required'));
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

  it('answers the contracted envelope with one item per key, allowed and denied', async () => {
    const select = jest.fn().mockResolvedValue([membershipRow]);
    const rpc = jest.fn().mockImplementation(async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'effective_permission') {
        if (args.p_capability === 'hse.inspections.create') return [{ allowed: true, reason_key: 'inherited_allow' }];
        if (args.p_capability === 'hse.dashboard.read') return [{ allowed: true, reason_key: 'explicit_allow' }];
        if (args.p_capability === 'hse.actions.close_review.critical') return [{ allowed: false, reason_key: 'explicit_deny' }];
        return [{ allowed: false, reason_key: 'inherited_deny' }];
      }
      return [];
    });
    const profile = await service(select, rpc).getCapabilities(user, 'tok', 't-1');

    expect(profile.items).toHaveLength(ENVELOPE_CAPABILITY_KEYS.length);
    for (const item of profile.items) {
      expect(Object.keys(item).sort()).toEqual(
        ['capabilityKey', 'effective', 'explicitDenyReason', 'reasonKey', 'scopeDetail', 'scopeType'],
      );
      expect(['allowed', 'denied', 'expired']).toContain(item.effective);
    }
    // An allowed key, decided by the rule evaluator itself.
    expect(profile.items.find((i) => i.capabilityKey === 'hse.inspections.create')).toEqual({
      capabilityKey: 'hse.inspections.create',
      effective: 'allowed',
      reasonKey: 'inherited_allow',
      scopeType: 'company',
      scopeDetail: null,
      explicitDenyReason: null,
    });
    // A denied key: the rule row refuses it outright, and the role path is not consulted.
    expect(profile.items.find((i) => i.capabilityKey === 'hse.actions.close_review.critical')).toEqual(
      expect.objectContaining({ effective: 'denied', reasonKey: 'explicit_deny' }),
    );
    // A second allowed key, this one from an explicit rule row.
    expect(profile.items.find((i) => i.capabilityKey === 'hse.dashboard.read')).toEqual(
      expect.objectContaining({ effective: 'allowed', reasonKey: 'explicit_allow' }),
    );
    // A key nothing grants stays denied, with the evaluator's own reason.
    expect(profile.items.find((i) => i.capabilityKey === 'core.workspace.access')).toEqual(
      expect.objectContaining({ effective: 'denied', reasonKey: 'inherited_deny' }),
    );
    expect(rpc).toHaveBeenCalledWith(
      'effective_permission',
      { p_person: 'm-1', p_tenant: 't-1', p_capability: 'core.workspace.access', p_scope_type: 'company', p_scope_id: null },
      'tok',
    );
    // One evaluator only: the envelope never mixes two answers for the same key.
    expect(rpc.mock.calls.some(([fn]) => fn === 'authorize')).toBe(false);
  });

  it('reports an expired rule as expired rather than a plain denial', async () => {
    const rpc = jest.fn().mockImplementation(async (fn: string) =>
      fn === 'effective_permission' ? [{ allowed: false, reason_key: 'expired' }] : false,
    );
    const profile = await service(jest.fn().mockResolvedValue([membershipRow]), rpc).getCapabilities(user, 'tok', 't-1');
    expect(profile.items.every((i) => i.effective === 'expired' && i.reasonKey === 'expired')).toBe(true);
  });

  it('denies a key the database could not answer instead of omitting it', async () => {
    const rpc = jest.fn().mockRejectedValue(new PostgrestError(404, 'PGRST202', 'Could not find the function'));
    const profile = await service(jest.fn().mockResolvedValue([membershipRow]), rpc).getCapabilities(user, 'tok', 't-1');
    expect(profile.items).toHaveLength(ENVELOPE_CAPABILITY_KEYS.length);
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
});
