import { apiError } from './api-error';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface TenantScopedRequest {
  headers: Record<string, string | string[] | undefined>;
  query?: Record<string, unknown>;
  tenantId?: string;
}

/**
 * The active company for a company-scoped call. CONTRACT.md §0 (DECISION-2) carries it in `X-Tenant-Id`; the routes
 * that predate the contract carry the same value as `?tenantId=`. Both are accepted, the header wins, and a call that
 * sends both must send the same value: two different companies in one request is a client bug, never a guess.
 * A missing or malformed value is 400 invalid_tenant_id before any database call.
 */
export function resolveTenantId(req: TenantScopedRequest): string {
  const header = req.headers['x-tenant-id'];
  const fromHeader = Array.isArray(header) ? header[0] : header;
  const rawQuery = req.query?.tenantId;
  const fromQuery = typeof rawQuery === 'string' ? rawQuery : undefined;

  const headerId = typeof fromHeader === 'string' ? fromHeader.trim() : undefined;
  const queryId = fromQuery?.trim();

  if (headerId && queryId && headerId.toLowerCase() !== queryId.toLowerCase()) throw apiError('invalid_tenant_id');
  const value = headerId || queryId;
  if (!value || !UUID.test(value)) throw apiError('invalid_tenant_id');
  return value.toLowerCase();
}

/**
 * The same rule, but absence is allowed: for a route that keeps the tenant in its body for the older client. A value
 * that IS present and malformed is still refused.
 */
export function optionalTenantId(req: TenantScopedRequest): string | undefined {
  const header = req.headers['x-tenant-id'];
  const fromHeader = Array.isArray(header) ? header[0] : header;
  const rawQuery = req.query?.tenantId;
  const fromQuery = typeof rawQuery === 'string' ? rawQuery : undefined;
  if (!fromHeader && !fromQuery) return undefined;
  return resolveTenantId(req);
}

/** Resolves once per request and remembers the answer, so a guard and a handler never disagree. */
export function tenantIdOf(req: TenantScopedRequest): string {
  if (req.tenantId) return req.tenantId;
  const id = resolveTenantId(req);
  req.tenantId = id;
  return id;
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}
