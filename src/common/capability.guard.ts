import { CanActivate, ExecutionContext, Injectable, Logger, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthenticatedRequest } from '../identity/supabase-auth.guard';
import { PostgrestService } from '../supabase/postgrest.service';
import { apiError } from './api-error';
import { mapDbError } from './db-errors';
import { tenantIdOf } from './tenant';

/** The two action values this API asks the database about. */
export type CapabilityAction = 'read' | 'write';

/** `manage_platform_tenants` is the key every platform route declares; the database decides who holds it and the
 *  operator RPCs raise `owner_only` for the mutations only the Platform Owner may make (CONTRACT.md §3). */
export const PLATFORM_CAPABILITY_KEY = 'manage_platform_tenants';

/**
 * CONTRACT.md §0.1 names the capability of each endpoint in its flat spelling, while the database catalogue keys
 * permissions in dotted form (`hse.actions.manage`, `hse.findings.read`, ...). This table is the ONE place the two
 * spellings meet: a route declares the contract key, the database receives the catalogue key. A contract key with no
 * dotted equivalent yet is sent as it is written, and every such key is listed in the pull request as something the
 * database PR must provide; nothing here invents a permission the matrix does not grant.
 */
export const CAPABILITY_KEY_MAP: Record<string, string> = {
  // Published by the database side of this change: nine new dotted keys plus nine existing ones. This is the whole list;
  // a route declares the CONTRACT spelling and the database receives the catalogue key.
  manage_platform_operators: 'platform.operators.manage',
  manage_platform_tenants: 'platform.tenants.manage',
  manage_platform_invitations: 'platform.invitations.manage',
  access_platform_workspace: 'platform.workspace.access',
  access_company_workspace: 'core.workspace.access',
  manage_structure: 'core.structure.manage',
  manage_user_lifecycle: 'iam.members.lifecycle',
  manage_company_access: 'iam.access_rules.manage',
  view_company_entitlements: 'core.entitlements.read',
  publish_forms: 'hse.forms.approve',
  manage_forms: 'hse.forms.manage',
  manage_inspections: 'hse.inspections.create',
  create_corrective_action: 'hse.actions.manage',
  advance_assigned_action: 'hse.actions.update_assigned',
  verify_action_closure: 'hse.actions.close_review',
  verify_critical_closure: 'hse.actions.close_review.critical',
  export_reports: 'export',
  view_hse_overview: 'hse.dashboard.read',
};

/** The key the database is asked about for a contract key. */
export function authorizeKey(capabilityKey: string): string {
  return CAPABILITY_KEY_MAP[capabilityKey] ?? capabilityKey;
}

export interface CapabilityRequirement {
  capabilityKey: string;
  action: CapabilityAction;
  /** false for the platform routes, which are not tenant-scoped and therefore have no X-Tenant-Id. */
  tenantScoped: boolean;
}

export const CAPABILITY = 'sentriq:capability';

/** Declares the one capability key CONTRACT.md gives an endpoint. The guard fails closed when the answer is not `true`. */
export const RequireCapability = (capabilityKey: string, action: CapabilityAction = 'write') =>
  SetMetadata(CAPABILITY, { capabilityKey, action, tenantScoped: true } satisfies CapabilityRequirement);

/** A platform route: any active operator may read, and the mutations the contract names are the owner's. */
export const RequirePlatformOperator = (action: CapabilityAction = 'read') =>
  SetMetadata(CAPABILITY, { capabilityKey: PLATFORM_CAPABILITY_KEY, action, tenantScoped: false } satisfies CapabilityRequirement);

/**
 * The answers `api.effective_permission` gives when a rule row in `iam.company_access_rules` refuses the caller
 * (SPEC §4.3's precedence, evaluated in the database). Any other refusal is `inherited_deny`: no rule row exists and
 * the caller's role bindings grant nothing, which is the case `api.authorize` answers precisely.
 */
const RULE_DENIALS = new Set(['expired', 'task_deny_overrides_broader_allow', 'explicit_deny']);

/** A request that remembers the membership it resolved, so a guard and a handler never ask twice. */
interface CapabilityRequest extends AuthenticatedRequest {
  membershipId?: string | null;
}

/**
 * Turns "one capability key per endpoint" (CONTRACT.md §0) into the database's own capability answer before the handler
 * runs. Two questions are asked, in this order, and the stricter answer wins:
 *
 *  1. `api.effective_permission` — the only function that reads `iam.company_access_rules`. It decides whenever it has
 *     a rule row for this person and capability: an allow row opens the call, and an explicit deny, a task-scope deny
 *     or an expired rule refuses it whatever the role model says.
 *  2. `api.authorize` — the read/write evaluation over role bindings and permission profiles. It is consulted when
 *     `effective_permission` answers `inherited_deny`, because that function's inherited path asks for write access
 *     only and on its own would refuse a read-only role its reads.
 *
 * So a call passes only when no rule row refuses it AND the role model grants it. Anything other than a literal
 * `true` denies, and a database fault stops the request instead of letting it through.
 */
@Injectable()
export class CapabilityGuard implements CanActivate {
  private readonly logger = new Logger(CapabilityGuard.name);
  constructor(private readonly reflector: Reflector, private readonly postgrest: PostgrestService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requirement = this.reflector.getAllAndOverride<CapabilityRequirement | undefined>(CAPABILITY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!requirement) return true;

    const req = context.switchToHttp().getRequest<CapabilityRequest>();
    const accessToken = req.accessToken as string;
    const capability = authorizeKey(requirement.capabilityKey);

    // A platform route has no company in scope, so there is no company rule row to consult: the operator RPCs behind
    // it refuse everything but the Platform Owner themselves.
    if (!requirement.tenantScoped) {
      if (await this.allowedByRole(accessToken, null, capability, requirement.action)) return true;
      throw apiError('capability_denied');
    }

    const tenantId = tenantIdOf(req);
    const membershipId = await this.membershipId(req, accessToken, tenantId);
    if (membershipId) {
      const verdict = await this.effectivePermission(accessToken, membershipId, tenantId, capability);
      if (verdict.allowed) return true;
      if (verdict.refused) throw apiError('capability_denied');
    }
    if (await this.allowedByRole(accessToken, tenantId, capability, requirement.action)) return true;
    throw apiError('capability_denied');
  }

  /** The caller's membership id in the active company: `api.effective_permission`'s first argument. */
  private async membershipId(req: CapabilityRequest, accessToken: string, tenantId: string): Promise<string | null> {
    if (req.membershipId !== undefined) return req.membershipId;
    let rows: { membershipId?: string }[];
    try {
      rows = await this.postgrest.select<{ membershipId?: string }[]>(
        'v_memberships',
        { id: `eq.${req.authUser?.id}`, workspaceId: `eq.${tenantId}`, status: 'eq.active', select: 'membershipId', limit: '1' },
        accessToken,
      );
    } catch (e) {
      throw mapDbError(e, this.logger);
    }
    req.membershipId = Array.isArray(rows) && rows[0]?.membershipId ? rows[0].membershipId : null;
    return req.membershipId;
  }

  /** `api.effective_permission` returns `(allowed, reason_key)`. `refused` is true only for a rule row's refusal. */
  private async effectivePermission(
    accessToken: string,
    membershipId: string,
    tenantId: string,
    capability: string,
  ): Promise<{ allowed: boolean; refused: boolean }> {
    let raw: unknown;
    try {
      raw = await this.postgrest.rpc<unknown>(
        'effective_permission',
        { p_person: membershipId, p_tenant: tenantId, p_capability: capability, p_scope_type: 'company', p_scope_id: null },
        accessToken,
      );
    } catch (e) {
      throw mapDbError(e, this.logger);
    }
    const row = (Array.isArray(raw) ? raw[0] : raw) as { allowed?: unknown; reason_key?: unknown } | null | undefined;
    if (!row) return { allowed: false, refused: false };
    if (row.allowed === true) return { allowed: true, refused: false };
    const reason = typeof row.reason_key === 'string' ? row.reason_key : '';
    return { allowed: false, refused: RULE_DENIALS.has(reason) };
  }

  private async allowedByRole(
    accessToken: string,
    tenantId: string | null,
    capability: string,
    action: CapabilityAction,
  ): Promise<boolean> {
    let allowed: unknown;
    try {
      allowed = await this.postgrest.rpc<boolean>(
        'authorize',
        {
          p_tenant_id: tenantId,
          p_permission_key: capability,
          p_action: action,
          p_site_id: null,
          p_org_unit_id: null,
          p_task_kind: null,
          p_task_id: null,
        },
        accessToken,
      );
    } catch (e) {
      throw mapDbError(e, this.logger);
    }
    return allowed === true;
  }
}
