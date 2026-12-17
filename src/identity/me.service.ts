import { Injectable, Logger } from '@nestjs/common';
import { apiError } from '../common/api-error';
import { authorizeKey } from '../common/capability.guard';
import { mapDbError } from '../common/db-errors';
import { PostgrestService } from '../supabase/postgrest.service';
import { AuthUser } from './identity.service';

/** One row of api.v_memberships, named as the view names it. */
export interface MembershipRow {
  membershipId: string;
  workspaceId: string;
  displayName: string | null;
  email: string | null;
  role: string;
  status: string;
  membershipLevel: string;
}

/** One row of api.v_my_tenants (SCHEMA.md §3.1: the companies the caller may enter). */
export interface MyTenantRow {
  id: string;
  code: string;
  name: string;
  nameAr: string | null;
  status: string;
  role: string;
}

export interface MeResponse {
  personId: string | null;
  name: string;
  nameAr: string;
  email: string | null;
  membershipRole: string | null;
  companyId: string | null;
  platformRole: 'platform_owner' | 'platform_subowner' | null;
  defaultRoute: string;
  locale: 'en' | 'ar';
}

/** SPEC.md §2: each role lands on its own workspace. The prototype's persona switcher is not reproduced; the route is derived. */
const DEFAULT_ROUTE: Record<string, string> = {
  company_superadmin: '/company/home',
  company_admin: '/company/home',
  hse_reviewer: '/hse/actions',
  supervisor: '/hse/overview',
  inspector: '/hse/inspections',
  worker: '/hse/overview',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class MeService {
  private readonly logger = new Logger(MeService.name);
  constructor(private readonly postgrest: PostgrestService) {}

  /**
   * GET /v1/me. The identity comes from the verified token, never from the client; the membership is read with the
   * caller's own token so RLS decides which row is theirs. `companyId` is optional: with it the response carries that
   * company's membership, without it the first active membership (a caller can belong to more than one company).
   */
  async me(user: AuthUser, accessToken: string, companyId: string | undefined, acceptLanguage: string | undefined): Promise<MeResponse> {
    // Two independent reads. Sequential they cost two round trips to the database, and every screen in the shell waits
    // on this call before it can render, so they go together.
    const [membership, platformRole] = await Promise.all([
      this.membership(user.id, accessToken, companyId),
      this.platformRole(accessToken),
    ]);
    const role = membership?.membershipLevel ?? membership?.role ?? null;
    return {
      personId: membership?.membershipId ?? null,
      name: membership?.displayName ?? user.email ?? '',
      nameAr: membership?.displayName ?? user.email ?? '',
      email: membership?.email ?? user.email ?? null,
      membershipRole: role,
      companyId: membership?.workspaceId ?? null,
      platformRole,
      defaultRoute: platformRole ? '/platform/overview' : DEFAULT_ROUTE[role ?? ''] ?? '/hse/overview',
      locale: (acceptLanguage ?? '').toLowerCase().startsWith('ar') ? 'ar' : 'en',
    };
  }

  /** GET /v1/me/tenants: the companies whose membership is active for this user. */
  async tenants(accessToken: string): Promise<MyTenantRow[]> {
    try {
      const rows = await this.postgrest.select<MyTenantRow[]>('v_my_tenants', { select: '*', order: 'name.asc' }, accessToken);
      return Array.isArray(rows) ? rows : [];
    } catch (e) {
      throw mapDbError(e, this.logger);
    }
  }

  private async membership(userId: string, accessToken: string, companyId?: string): Promise<MembershipRow | null> {
    const query: Record<string, string> = {
      id: `eq.${userId}`,
      status: 'eq.active',
      select: '*',
      order: 'workspaceId.asc',
      limit: '1',
    };
    if (companyId) query.workspaceId = `eq.${companyId}`;
    try {
      const rows = await this.postgrest.select<MembershipRow[]>('v_memberships', query, accessToken);
      return Array.isArray(rows) ? rows[0] ?? null : null;
    } catch (e) {
      throw mapDbError(e, this.logger);
    }
  }

  /**
   * The platform role is not readable from the tenant schema, so it is asked as two capability questions: only the
   * owner holds `manage_platform_operators`, and both operators hold `manage_platform_tenants` for reading.
   *
   * CONTRACT.md spells those keys flat and the database catalogue keys them dotted, so the question goes through
   * authorizeKey(), the same table the capability guard asks with. Asked with the flat spelling the database
   * answered false for a real Platform Owner, who then landed on "No workspace to open yet" with no way forward.
   */
  private async platformRole(accessToken: string): Promise<'platform_owner' | 'platform_subowner' | null> {
    const ask = async (key: string): Promise<boolean> => {
      try {
        return (await this.postgrest.rpc<boolean>('authorize', {
          p_tenant_id: null,
          p_permission_key: key,
          p_action: 'read',
          p_site_id: null,
          p_org_unit_id: null,
          p_task_kind: null,
          p_task_id: null,
        }, accessToken)) === true;
      } catch {
        return false;
      }
    };
    if (await ask(authorizeKey('manage_platform_operators'))) return 'platform_owner';
    if (await ask(authorizeKey('manage_platform_tenants'))) return 'platform_subowner';
    return null;
  }
}

/** The contract's own guard: a company context that is not a uuid is refused before any read. */
export function assertCompanyId(companyId: string | undefined): string | undefined {
  if (companyId === undefined || companyId === '') return undefined;
  if (!UUID.test(companyId)) throw apiError('invalid_tenant_id');
  return companyId.toLowerCase();
}
