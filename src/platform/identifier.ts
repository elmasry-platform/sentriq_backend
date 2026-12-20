import { apiError } from '../common/api-error';
import { isUuid } from '../common/tenant';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MODULE_KEY = /^[a-z][a-z0-9_]{0,59}$/;

function segment(raw: string, field: string): string {
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    throw apiError('validation_failed', { fields: [{ field, constraints: ['the value is not a valid path segment'] }] });
  }
}

/**
 * The platform mutations take either the row id or the identifier the operator actually holds: a member, operator or
 * invitee by email, an entitlement by module key. This turns one path segment into that pair; exactly one side is set,
 * and the database refuses a call that carries both or neither (`validation_failed`). A value that is neither shape is
 * refused here, before the database, so the operator gets a field error instead of a failed lookup.
 */
export function idOrEmail(raw: string, field: string): { id: string | null; email: string | null } {
  const value = segment(raw, field);
  const looksLikeId: boolean = isUuid(value);
  if (looksLikeId) return { id: value, email: null };
  if (EMAIL.test(value)) return { id: null, email: value.toLowerCase() };
  throw apiError('validation_failed', { fields: [{ field, constraints: ['give a record id or an email address'] }] });
}

export function idOrModuleKey(raw: string, field: string): { id: string | null; moduleKey: string | null } {
  const value = segment(raw, field);
  const looksLikeId: boolean = isUuid(value);
  if (looksLikeId) return { id: value, moduleKey: null };
  if (MODULE_KEY.test(value)) return { id: null, moduleKey: value };
  throw apiError('validation_failed', { fields: [{ field, constraints: ['give an entitlement id or a module key'] }] });
}
