import { Logger } from '@nestjs/common';
import { PostgrestService } from '../supabase/postgrest.service';

/**
 * A suspended company answers `company_suspended`, never a page of plausible empty data.
 *
 * His 20 Dec decision (b): authentication may succeed, workspace access is denied, the suspended state is shown
 * clearly, and platform owners and subowners still manage the company through the control plane. The database already
 * refuses the two things gated on it - `api.platform_enter_company` raises `company_not_active`, and the read policies
 * that gate work ask for `t.status = 'active'` - but a member holding an active membership of a suspended company was
 * getting whatever the filter left behind: empty lists, which read as "nothing here" rather than "closed".
 *
 * The check lives in `SupabaseAuthGuard`, which every route already runs and which is the one place that knows who the
 * caller is, so there is no second guard and no route that has to remember to annotate itself. It reads the company
 * once per request and caches the answer on the request; anything that later wants the same answer reads
 * `req.companyStatus` rather than asking again. Platform console calls carry no company header and pay nothing.
 *
 * FAILURE POLICY - deliberate, and fail-open. If the status read times out, errors, or the view answers nothing, the
 * request continues to the route's own guards and RLS: the worst case is exactly today's behaviour, whereas failing
 * closed would turn one transient read error into an outage on every company-scoped route in the product. The only
 * thing that refuses a request here is a row that positively says the company is not active.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CompanyScopedRequest {
  headers?: Record<string, string | string[] | undefined>;
  query?: Record<string, unknown>;
  /** Set by SupabaseAuthGuard: the company's status for this request, read once. Null means it could not be read. */
  companyStatus?: string | null;
}

/**
 * The company this request names, when that company is unambiguously identified: a UUID from the header or the query,
 * and not two different values. Everything else - missing, malformed, or header and query disagreeing - is
 * `resolveTenantId`'s 400 to answer, and this check stays out of it so that a bad request still reaches no database.
 */
export function tenantIdFrom(req: CompanyScopedRequest): string | undefined {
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

/** The status of the company this request names, read once per request. Null when it is not known. */
export async function companyStatusOf(
  postgrest: Pick<PostgrestService, 'select'>,
  req: CompanyScopedRequest,
  accessToken: string,
  logger: Logger,
): Promise<string | null> {
  const tenantId = tenantIdFrom(req);
  if (!tenantId) return null;
  if (req.companyStatus !== undefined) return req.companyStatus;

  try {
    const rows = await postgrest.select<{ status?: string }[]>(
      'v_my_tenants',
      { id: `eq.${tenantId}`, select: 'status', limit: '1' },
      accessToken,
    );
    req.companyStatus = Array.isArray(rows) && rows[0]?.status ? rows[0].status : null;
  } catch (cause) {
    // Fail open, deliberately: see the failure policy above. Logged so a flapping read is visible rather than silent.
    req.companyStatus = null;
    logger.warn(`company status unreadable for ${tenantId}: ${(cause as Error)?.message ?? cause}`);
  }
  return req.companyStatus;
}

/** True when the company this request names is positively not active. */
export function companyIsClosed(status: string | null | undefined): boolean {
  return typeof status === 'string' && status !== 'active';
}
