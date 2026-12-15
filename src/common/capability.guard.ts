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
 * spellings meet: a route declares the contract key, `api.authorize` receives the catalogue key. A contract key with no
 * dotted equivalent yet is sent as it is written, and every such key is listed in the pull request as something the
 * database PR must provide; nothing here invents a permission the matrix does not grant.
 */
export const CAPABILITY_KEY_MAP: Record<string, string> = {
  // Published by the database side of this change: nine new dotted keys plus nine existing ones. This is the whole list;
  // a route declares the CONTRACT spelling and api.authorize receives the catalogue key.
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

/** The key api.authorize is asked about for a contract key. */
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
 * Turns "one capability key per endpoint" (CONTRACT.md §0) into one `api.authorize` call before the handler runs.
 * The database answers; this guard only translates. Anything other than a literal `true` denies, and a database fault
 * stops the request instead of letting it through.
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

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const tenantId = requirement.tenantScoped ? tenantIdOf(req) : null;
    const accessToken = req.accessToken as string;

    let allowed: unknown;
    try {
      allowed = await this.postgrest.rpc<boolean>(
        'authorize',
        {
          p_tenant_id: tenantId,
          p_permission_key: authorizeKey(requirement.capabilityKey),
          p_action: requirement.action,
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
    if (allowed !== true) throw apiError('capability_denied');
    return true;
  }
}
