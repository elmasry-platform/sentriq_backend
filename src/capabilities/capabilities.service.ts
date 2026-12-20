import { BadGatewayException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { AuthUser } from '../identity/identity.service';
import { CATALOGUE_RPC_TIMEOUT_MS, DatabaseTimeoutException, isDbTimeout, normalizePostgrestError, PostgrestError, PostgrestService } from '../supabase/postgrest.service';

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

/** One row of api.my_capabilities. The decision columns are read as they arrive, never inferred. */
interface CapabilityRow {
  capability_key?: unknown;
  effective?: unknown;
  reason_key?: unknown;
  scope_type?: unknown;
  scope_detail?: unknown;
  explicit_deny_reason?: unknown;
}

/** Scope arguments of api.my_capabilities: every one null is the tenant-wide answer. */
export interface CapabilityScope {
  siteId?: string | null;
  orgUnitId?: string | null;
  taskKind?: string | null;
  taskId?: string | null;
}

const EFFECTIVE_VALUES = new Set(['allowed', 'denied', 'expired']);

/**
 * The keys the journey UI checks (lib/sentriq/journey/capabilities.ts CAPABILITY). api.my_capabilities answers the whole
 * catalogue; the API narrows to these, because a key the UI never asks about is payload nobody reads.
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

/** The four keys a platform operator's envelope answers. A company key is never answered without a company. */
export const PLATFORM_ENVELOPE_KEYS: readonly string[] = ENVELOPE_CAPABILITY_KEYS.filter((key) => key.startsWith('platform.'));

export interface CapabilitiesProfile {
  user: { id: string; email?: string };
  /** Null for the platform workspace, which has no company in scope. */
  tenantId: string | null;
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

/** A key the database did not decide: denied, and labelled so the difference from "not permitted" stays visible. */
function unresolved(capabilityKey: string): CapabilityItemDto {
  return {
    capabilityKey,
    effective: 'denied',
    reasonKey: 'unresolved',
    scopeType: null,
    scopeDetail: null,
    explicitDenyReason: null,
  };
}

function toItem(capabilityKey: string, row: CapabilityRow | undefined): CapabilityItemDto {
  const effective = typeof row?.effective === 'string' && EFFECTIVE_VALUES.has(row.effective) ? row.effective : null;
  // No row, or a row that carries no decision column: fail closed, never read a different column for it.
  if (!effective) return unresolved(capabilityKey);
  return {
    capabilityKey,
    effective: effective as CapabilityItemDto['effective'],
    reasonKey: typeof row?.reason_key === 'string' ? row.reason_key : '',
    scopeType: typeof row?.scope_type === 'string' ? row.scope_type : null,
    scopeDetail: typeof row?.scope_detail === 'string' ? row.scope_detail : null,
    explicitDenyReason: typeof row?.explicit_deny_reason === 'string' ? row.explicit_deny_reason : null,
  };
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

  async getCapabilities(
    user: AuthUser,
    accessToken: string,
    tenantId: string,
    scope: CapabilityScope = {},
  ): Promise<CapabilitiesProfile> {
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
        if (error instanceof PostgrestError && (error.code === '42501' || error.status === 401 || error.status === 403)) {
          entitlements = null;
        } else {
          throw this.rethrow(error);
        }
      }
    }

    // A membership that exists and is not active is a closed door on its own terms: suspended, invited, revoked. It is
    // refused here and the database is not asked, so nothing about an entry can reopen it.
    if (row && row.status !== 'active') {
      throw new ForbiddenException({ code: 'capability_denied' });
    }

    // No membership row at all. That is the design for a platform operator, and it is also the platform owner's own
    // shape, so the view cannot tell "not a member, go away" from "entered this company read-only". Only the database
    // can: api.my_capabilities answers the owner's read-only envelope while an unexpired entry session exists for this
    // operator and this company, and raises 42501 when there is none, which rethrow turns into the same 403 as before.
    // The question is therefore asked, and the answer is whatever the gate says - never a rule invented here.
    if (!row) {
      const items = await this.envelope(accessToken, tenantId, scope);
      return {
        user: { id: user.id, email: user.email },
        tenantId,
        membership: null,
        entitlements: null,
        items,
        delegatedSiteIds: [],
      };
    }

    const items = await this.envelope(accessToken, tenantId, scope);

    return {
      // The profile the portal client already reads, unchanged...
      user: { id: user.id, email: user.email },
      tenantId,
      membership: {
        id: row.membershipId,
        level: row.membershipLevel,
        status: row.status,
        displayName: row.displayName,
        siteIds: row.siteIds ?? [],
        functionalRoles: row.functionalRoles ?? [],
      },
      entitlements,
      // ...and the envelope the journey client reads beside it (CONTRACT §2).
      items,
      delegatedSiteIds: row.siteIds ?? [],
    };
  }

  /**
   * One row per capability the UI checks, from `api.my_capabilities`: one round trip, the catalogue-wide decision for the
   * caller's own membership, computed by private.phase1_permission_allowed so the envelope cannot drift from the guard
   * that protects the route. Filtered to the UI's keys; a key the function did not answer, or answered in a shape that
   * carries no decision, is denied with reasonKey 'unresolved' rather than dropped.
   */
  private async envelope(accessToken: string, tenantId: string, scope: CapabilityScope = {}): Promise<CapabilityItemDto[]> {
    let rows: CapabilityRow[];
    try {
      // One attempt with the catalogue ceiling: this RPC evaluates every enabled key through the resolver, so it is
      // slow by nature (2.76 s measured) and a 3 s retry loop only turned that into an intermittent 504.
      const raw = await this.postgrest.rpcSingle<CapabilityRow[] | null>(
        'my_capabilities',
        {
          p_tenant: tenantId,
          p_site_id: scope.siteId ?? null,
          p_org_unit_id: scope.orgUnitId ?? null,
          p_task_kind: scope.taskKind ?? null,
          p_task_id: scope.taskId ?? null,
        },
        accessToken,
        CATALOGUE_RPC_TIMEOUT_MS,
      );
      rows = Array.isArray(raw) ? raw : [];
    } catch (error) {
      // 42501 is the function's own answer that the caller has no active membership in this company: that is a closed
      // door, not an empty capability list, so it stays an error. A 401/403 from the same call is the same refusal even
      // when PostgREST does not repeat the SQLSTATE in the body.
      if (error instanceof PostgrestError && (error.code === '42501' || error.status === 401 || error.status === 403)) {
        throw new ForbiddenException({ code: 'capability_denied' });
      }
      // Anything else (the function is not there yet, a transient failure) denies every key; the request still answers.
      this.logger.warn('capability envelope: api.my_capabilities did not answer, every key is denied');
      if (error instanceof Error) this.logger.debug(error.message);
      return ENVELOPE_CAPABILITY_KEYS.map((key) => unresolved(key));
    }
    const byKey = new Map<string, CapabilityRow>();
    for (const row of rows) {
      if (typeof row.capability_key === 'string') byKey.set(row.capability_key, row);
    }
    return ENVELOPE_CAPABILITY_KEYS.map((key) => toItem(key, byKey.get(key)));
  }

  /**
   * The platform workspace has no company in scope, and a platform operator cannot hold a membership
   * (private.guard_operator_membership_separation), so api.my_capabilities can never answer for it: the owner's
   * envelope was never answered, and every gated control in the platform workspace read as denied while the same
   * keys were answered true by api.authorize. api.my_platform_capabilities answers those four keys from that same
   * tenantless branch, and refuses a caller with no operator row rather than returning an empty envelope.
   */
  async getPlatformCapabilities(user: AuthUser, accessToken: string): Promise<CapabilitiesProfile> {
    const profile = (items: CapabilityItemDto[]): CapabilitiesProfile => ({
      user: { id: user.id, email: user.email },
      tenantId: null,
      membership: null,
      entitlements: null,
      items,
      delegatedSiteIds: [],
    });
    let rows: CapabilityRow[];
    try {
      const raw = await this.postgrest.rpc<CapabilityRow[] | null>('my_platform_capabilities', {}, accessToken);
      rows = Array.isArray(raw) ? raw : [];
    } catch (error) {
      // Same reading as the tenant envelope: 42501 is the database's own refusal of a caller with no operator row.
      if (error instanceof PostgrestError && (error.code === '42501' || error.status === 401 || error.status === 403)) {
        throw new ForbiddenException({ code: 'capability_denied' });
      }
      this.logger.warn('platform capability envelope: api.my_platform_capabilities did not answer, every key is denied');
      if (error instanceof Error) this.logger.debug(error.message);
      return profile(PLATFORM_ENVELOPE_KEYS.map((key) => unresolved(key)));
    }
    const byKey = new Map<string, CapabilityRow>();
    for (const row of rows) {
      if (typeof row.capability_key === 'string') byKey.set(row.capability_key, row);
    }
    return profile(PLATFORM_ENVELOPE_KEYS.map((key) => toItem(key, byKey.get(key))));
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
