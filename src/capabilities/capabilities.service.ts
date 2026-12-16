import { BadGatewayException, Injectable, Logger } from '@nestjs/common';
import { AuthUser } from '../identity/identity.service';
import { DatabaseTimeoutException, isDbTimeout, normalizePostgrestError, PostgrestError, PostgrestService } from '../supabase/postgrest.service';

export interface MembershipRow {
  id: string;
  membershipId: string;
  workspaceId: string;
  displayName: string | null;
  email: string | null;
  role: string;
  status: string;
  siteIds: string[];
  membershipLevel: string;
  functionalRoles: string[];
}

export interface EntitlementRow {
  entitlement_kind: string;
  entitlement_key: string;
  entitled: boolean;
}

/**
 * CONTRACT §2: the capability envelope the journey screens read. One row per key the UI checks, with the database's own
 * answer for this membership. `can()` in the portal denies anything the envelope does not carry, so an absent key is a
 * denial there; here every key is always answered.
 */
export interface CapabilityItemDto {
  capabilityKey: string;
  effective: 'allowed' | 'denied' | 'expired';
  reasonKey: string;
  scopeType: string | null;
  scopeDetail: string | null;
  explicitDenyReason: string | null;
}

/**
 * The keys the journey UI checks (lib/sentriq/journey/capabilities.ts CAPABILITY). The envelope answers exactly these:
 * api.list_permission_catalog is operator/superadmin-only, so a company member cannot be given the whole catalogue, and
 * a key the UI never asks about would only cost a round trip.
 */
export const ENVELOPE_CAPABILITY_KEYS: readonly string[] = [
  'platform.workspace.access',
  'platform.operators.manage',
  'platform.tenants.manage',
  'platform.invitations.manage',
  'core.workspace.access',
  'core.structure.manage',
  'iam.members.lifecycle',
  'iam.access_rules.manage',
  'core.entitlements.read',
  'hse.forms.approve',
  'hse.forms.manage',
  'hse.inspections.create',
  'hse.actions.manage',
  'hse.actions.update_assigned',
  'hse.actions.close_review',
  'hse.actions.close_review.critical',
  'export',
  'hse.dashboard.read',
];

/** The reason keys `api.effective_permission` answers when a company rule row refuses the caller (SPEC §4.3). */
const RULE_DENIALS = new Set(['expired', 'task_deny_overrides_broader_allow', 'explicit_deny']);

export interface CapabilitiesProfile {
  user: { id: string; email?: string };
  tenantId: string;
  membership: {
    id: string;
    level: string;
    status: string;
    displayName: string | null;
    siteIds: string[];
    functionalRoles: string[];
  } | null;
  entitlements: EntitlementRow[] | null;
  /** The contracted envelope (CONTRACT §2). Present on every response, empty for a caller with no active membership. */
  items: CapabilityItemDto[];
  /** Sites the caller's membership delegates to, from v_memberships.siteIds. */
  delegatedSiteIds: string[];
}

/**
 * Builds the caller's capabilities profile for one tenant. Every database
 * read goes through PostgREST with the caller's own token, so RLS decides
 * what is visible; this service only shapes the response for the UI.
 */
@Injectable()
export class CapabilitiesService {
  private readonly logger = new Logger(CapabilitiesService.name);
  constructor(private readonly postgrest: PostgrestService) {}

  async getCapabilities(user: AuthUser, accessToken: string, tenantId: string): Promise<CapabilitiesProfile> {
    let rows: MembershipRow[];
    try {
      rows = await this.postgrest.select<MembershipRow[]>(
        'v_memberships',
        { id: `eq.${user.id}`, workspaceId: `eq.${tenantId}`, select: '*', limit: '1' },
        accessToken,
      );
    } catch (error) {
      throw this.rethrow(error);
    }
    const row = rows[0] ?? null;

    // `api.list_my_entitlements` is Company-Superadmin-only by contract; for
    // other levels (or a rejected call) entitlements stay null instead of
    // failing the whole profile.
    let entitlements: EntitlementRow[] | null = null;
    if (row && row.status === 'active' && row.membershipLevel === 'company_superadmin') {
      try {
        entitlements = await this.postgrest.rpc<EntitlementRow[]>(
          'list_my_entitlements',
          { p_tenant_id: tenantId },
          accessToken,
        );
      } catch (error) {
        if (error instanceof PostgrestError && error.code === '42501') {
          entitlements = null;
        } else {
          throw this.rethrow(error);
        }
      }
    }

    const items = row && row.status === 'active' ? await this.envelope(accessToken, tenantId, row.membershipId) : [];

    return {
      // The profile the portal client already reads, unchanged...
      user: { id: user.id, email: user.email },
      tenantId,
      membership: row
        ? {
            id: row.membershipId,
            level: row.membershipLevel,
            status: row.status,
            displayName: row.displayName,
            siteIds: row.siteIds ?? [],
            functionalRoles: row.functionalRoles ?? [],
          }
        : null,
      entitlements,
      // ...and the envelope the journey client reads beside it (CONTRACT §2).
      items,
      delegatedSiteIds: row?.siteIds ?? [],
    };
  }

  /**
   * One row per capability the UI checks, from the database's own per-key evaluators: `api.effective_permission` first
   * (it is the only function that reads iam.company_access_rules and can refuse outright), then `api.authorize` for the
   * inherited path when no rule row decides. A key whose evaluation fails is denied, never omitted: the UI fails closed
   * and an omitted key would read the same, but the reason stays visible here.
   */
  private async envelope(accessToken: string, tenantId: string, membershipId: string): Promise<CapabilityItemDto[]> {
    return Promise.all(ENVELOPE_CAPABILITY_KEYS.map((key) => this.decide(accessToken, tenantId, membershipId, key)));
  }

  private async decide(accessToken: string, tenantId: string, membershipId: string, capabilityKey: string): Promise<CapabilityItemDto> {
    const item = (effective: CapabilityItemDto['effective'], reasonKey: string): CapabilityItemDto => ({
      capabilityKey,
      effective,
      reasonKey,
      scopeType: 'company',
      scopeDetail: null,
      explicitDenyReason: null,
    });
    try {
      const raw = await this.postgrest.rpc<unknown>(
        'effective_permission',
        { p_person: membershipId, p_tenant: tenantId, p_capability: capabilityKey, p_scope_type: 'company', p_scope_id: null },
        accessToken,
      );
      const row = (Array.isArray(raw) ? raw[0] : raw) as { allowed?: unknown; reason_key?: unknown } | null | undefined;
      const reason = typeof row?.reason_key === 'string' ? row.reason_key : '';
      if (row?.allowed === true) return item('allowed', reason || 'allowed');
      // A rule row decided against the caller: report it as it answered, including an expired rule.
      if (RULE_DENIALS.has(reason)) return item(reason === 'expired' ? 'expired' : 'denied', reason);
      const byRole = await this.postgrest.rpc<boolean>(
        'authorize',
        { p_tenant_id: tenantId, p_permission_key: capabilityKey, p_action: 'read', p_site_id: null, p_org_unit_id: null, p_task_kind: null, p_task_id: null },
        accessToken,
      );
      return byRole === true ? item('allowed', 'inherited_allow') : item('denied', reason || 'inherited_deny');
    } catch (error) {
      // One key the database could not answer does not fail the whole envelope; it denies that key and is logged.
      this.logger.warn(`capability envelope unresolved key=${capabilityKey}`);
      if (error instanceof Error) this.logger.debug(error.message);
      return item('denied', 'unresolved');
    }
  }

  async authorize(
    accessToken: string,
    args: {
      tenantId: string;
      permissionKey: string;
      action: string;
      siteId?: string;
      orgUnitId?: string;
      taskKind?: string;
      taskId?: string;
    },
  ): Promise<{ allowed: boolean }> {
    try {
      const allowed = await this.postgrest.rpc<boolean>(
        'authorize',
        {
          p_tenant_id: args.tenantId,
          p_permission_key: args.permissionKey,
          p_action: args.action,
          p_site_id: args.siteId ?? null,
          p_org_unit_id: args.orgUnitId ?? null,
          p_task_kind: args.taskKind ?? null,
          p_task_id: args.taskId ?? null,
        },
        accessToken,
      );
      return { allowed: allowed === true };
    } catch (error) {
      throw this.rethrow(error);
    }
  }

  private rethrow(rawError: unknown): Error {
    const error = normalizePostgrestError(rawError);
    if (error instanceof PostgrestError) {
      // The database (RLS, RPC guards) is the authorization boundary; surface
      // its decision without leaking internals.
      this.logger.warn(`database_error code=${error.code ?? error.status}`);
      if (isDbTimeout(error)) return new DatabaseTimeoutException(false);
      return new BadGatewayException('database_error');
    }
    return error instanceof Error ? error : new Error('unknown_error');
  }
}
