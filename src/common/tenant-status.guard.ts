import { CanActivate, ExecutionContext, Injectable, Logger } from '@nestjs/common';
import { PostgrestService } from '../supabase/postgrest.service';
import { apiError } from './api-error';

/**
 * A suspended company answers company_suspended, never a page of plausible empty data.
 *
 * His 20 Dec decision (b): authentication may succeed, workspace access is denied, and the state is shown clearly. The
 * database already refuses the two things that were gated on it - `api.platform_enter_company` raises
 * `company_not_active`, and the read policies that gate work ask for `t.status = 'active'` - but a member holding an
 * active membership of a suspended company was getting whatever the filter left behind: empty lists, which read as
 * "nothing here" rather than "closed". That is the same silent-emptiness shape as the member-count defect, and it is
 * what this guard removes.
 *
 * It is registered as a GLOBAL guard, so it runs for every route rather than for the ones somebody remembered to
 * annotate, and it decides only on facts it can read:
 *   - the company in scope is the one the request names in `X-Tenant-Id` or `?tenantId=`, the same two places
 *     `resolveTenantId` reads, so the gate and the handler can never disagree about which company is meant;
 *   - its status comes from `api.v_my_tenants` with the caller's own token, which answers for a member of a suspended
 *     company (202612200021 lets them read their own tenant row) and answers nothing for anyone else.
 * A company whose status cannot be read, or that the caller has no row for, is left to the route's own guards: an
 * unreadable answer is not evidence of suspension, and a platform operator's console calls carry no tenant header at
 * all. Only a row that says the company is not active refuses here, and it refuses with the contract's own code.
 */
@Injectable()
export class TenantStatusGuard implements CanActivate {
  private readonly logger = new Logger(TenantStatusGuard.name);

  constructor(private readonly postgrest: PostgrestService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<TenantRequest>();
    const tenantId = tenantIdFrom(req);
    if (!tenantId) return true;

    const token = bearerOf(req.headers?.['authorization']);
    if (!token) return true;

    const rows = await this.statusOf(tenantId, token);
    const status = Array.isArray(rows) && rows[0] ? rows[0].status : undefined;
    if (status && status !== 'active') throw apiError('company_suspended');
    return true;
  }

  private async statusOf(tenantId: string, token: string): Promise<{ status?: string }[] | null> {
    try {
      return await this.postgrest.select<{ status?: string }[]>(
        'v_my_tenants',
        { id: `eq.${tenantId}`, select: 'status', limit: '1' },
        token,
      );
    } catch (cause) {
      this.logger.warn(`tenant status unreadable for ${tenantId}: ${(cause as Error)?.message ?? cause}`);
      return null;
    }
  }
}

export interface TenantRequest {
  headers?: Record<string, string | string[] | undefined>;
  query?: Record<string, unknown>;
}

/** The company this request names, or undefined when it names none. Mirrors `resolveTenantId` without throwing: a
 *  malformed value is that function's 400 to answer, not this guard's. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The company this request names, when that company is unambiguously identified: a UUID, from the header or the query,
 * and not two different values. Everything else - missing, malformed, or header and query disagreeing - is
 * `resolveTenantId`'s 400 to answer, and this guard stays out of it so that a bad request still reaches no database.
 */
export function tenantIdFrom(req: TenantRequest): string | undefined {
  const header = req.headers?.['x-tenant-id'];
  const fromHeader = Array.isArray(header) ? header[0] : header;
  const rawQuery = req.query?.['tenantId'];
  const fromQuery = typeof rawQuery === 'string' ? rawQuery : undefined;
  const headerId = typeof fromHeader === 'string' ? fromHeader.trim() : '';
  const queryId = (fromQuery ?? '').trim();
  if (headerId && queryId && headerId.toLowerCase() !== queryId.toLowerCase()) return undefined;
  const value = headerId || queryId;
  return UUID.test(value) ? value.toLowerCase() : undefined;
}

/** The bearer token of an Authorization header, or undefined. */
export function bearerOf(header: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(header) ? header[0] : header;
  if (typeof raw !== 'string') return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  return match ? match[1].trim() : undefined;
}
