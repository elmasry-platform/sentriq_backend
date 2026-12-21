import { BadGatewayException, HttpException, Logger } from '@nestjs/common';
import { apiError, ErrorCode } from './api-error';
import { BusyException, DatabaseTimeoutException, isDbTimeout, isLockTimeout, normalizePostgrestError, PostgrestError } from '../supabase/postgrest.service';

/**
 * Database refusal names (raise exception '<name>' in the api.* RPCs of SCHEMA.md §3) to the machine codes of
 * CONTRACT.md §7. A name that is not here is not guessed at: it becomes 502 database_error, the same treatment the
 * existing services give an unmapped name, and it shows up in the logs as one line.
 */
export const DB_ERROR_CODES: Record<string, ErrorCode> = {
  company_not_active: 'company_suspended',
  validation_failed: 'validation_failed',
  reason_required: 'reason_required',
  assignee_equals_reviewer: 'assignee_equals_reviewer',
  contractor_company_required: 'contractor_company_required',
  multiple_primary_engagements: 'multiple_primary_engagements',
  required_answers_missing: 'required_answers_missing',
  site_required: 'site_required',
  org_unit_required: 'org_unit_required',
  org_unit_site_mismatch: 'org_unit_site_mismatch',
  engagement_site_org_mismatch: 'org_unit_site_mismatch',
  engagement_site_not_found: 'site_not_in_tenant',
  due_date_in_past: 'validation_failed',
  site_not_in_tenant: 'site_not_in_tenant',
  empty_note: 'empty_note',
  unknown_question: 'unknown_question',
  form_not_published: 'form_not_published',
  invalid_duration: 'invalid_duration',
  rationale_required: 'rationale_required',
  expiry_in_past: 'expiry_in_past',
  deny_reason_required: 'deny_reason_required',
  capability_denied: 'capability_denied',
  owner_only: 'owner_only',
  self_closure_forbidden: 'self_closure_forbidden',
  site_outside_delegation: 'site_outside_delegation',
  notes_only_scope_required: 'notes_only_scope_required',
  not_found: 'not_found',
  company_not_found: 'company_not_found',
  finding_not_found: 'finding_not_found',
  person_not_found: 'person_not_found',
  ambiguous_person: 'ambiguous_person',
  entitlement_not_found: 'entitlement_not_found',
  ambiguous_entitlement: 'ambiguous_entitlement',
  operator_not_found: 'operator_not_found',
  ambiguous_operator: 'ambiguous_operator',
  invitation_not_found: 'invitation_not_found',
  ambiguous_invitation: 'ambiguous_invitation',
  template_not_found: 'template_not_found',
  action_not_found: 'not_found',
  stale_revision: 'stale_revision',
  revision_conflict: 'stale_revision',
  action_revision_conflict: 'stale_revision',
  invalid_transition: 'invalid_transition',
  status_transition_not_allowed: 'invalid_transition',
  code_taken: 'code_taken',
  email_exists: 'email_exists',
  invitation_pending: 'invitation_pending',
  not_resendable: 'not_resendable',
  scope_not_grantable: 'scope_not_grantable',
  published_immutable: 'published_immutable',
  form_content_change_requires_draft: 'published_immutable',
  already_published: 'already_published',
  already_submitted: 'already_submitted',
  inspection_already_submitted: 'already_submitted',
  inspection_not_in_progress: 'inspection_not_in_progress',
  duplicate_action: 'duplicate_action',
  copy_conflict: 'copy_conflict',
  cannot_deactivate_owner: 'cannot_deactivate_owner',
  too_large: 'too_large',
  file_too_large: 'too_large',
  entitlement_inactive: 'entitlement_inactive',
  module_not_enabled: 'entitlement_inactive',
  forbidden: 'forbidden',
  insufficient_privilege: 'forbidden',
  not_permitted: 'capability_denied',
  permission_catalog_not_allowed: 'capability_denied',
};

/**
 * One translation for every new service: the database's own refusal name (or SQLSTATE) to the contract's HTTP answer.
 * Timeouts, lock timeouts and transport faults keep the codes the existing routes already use, so the UI behaves the
 * same on the old and the new surface.
 */
/** The identifiers PostgreSQL puts in an integrity violation's message: they name a column and a constraint, no row data. */
const VIOLATED_COLUMN = /column "([^"]+)"/;
const VIOLATED_CONSTRAINT = /constraint "([^"]+)"/;

/**
 * A NOT NULL, foreign key or CHECK violation is a client mistake, not a database fault: the same request will fail the
 * same way until the caller changes it. It answers 400 validation_failed with the column and constraint named, so it is
 * never mistaken for the 502 database_error that a broken database produces.
 */
const INTEGRITY_LABELS: Record<string, string> = { '23502': 'not_null', '23503': 'foreign_key', '23514': 'check' };

function integrityError(e: PostgrestError): HttpException {
  const column = VIOLATED_COLUMN.exec(e.message)?.[1];
  const constraint = VIOLATED_CONSTRAINT.exec(e.message)?.[1];
  const label = constraint ?? INTEGRITY_LABELS[e.code ?? ''] ?? 'integrity_violation';
  return apiError('validation_failed', { fields: [{ field: column ?? constraint ?? 'request', constraints: [label] }] });
}

/**
 * The form lifecycle guards (database 202611250058, 202612040001) refuse with names that were not in the catalogue above,
 * so a publish refusal used to arrive as a blank `validation_failed`: the client could not tell a stale revision from a
 * locked approval or a definition the database rejected. Each name now maps to the contract code that tells the truth,
 * and the database's own name always travels in `details.reason` so nothing is lost on the way out.
 */
export const FORM_REFUSALS: Record<string, ErrorCode> = {
  form_not_in_approval: 'invalid_transition',
  form_locked_in_approval: 'invalid_transition',
  form_status_transition_not_allowed: 'invalid_transition',
  form_content_change_requires_draft: 'published_immutable',
  form_change_note_required: 'validation_failed',
  form_publish_requires_approval: 'forbidden',
  form_approver_must_differ_from_author: 'forbidden',
  form_validation_failed: 'validation_failed',
  form_not_found: 'not_found',
};

/** The definition errors the database returns in the detail of a form_validation_failed, when it sent them. */
function formErrors(detail?: string): unknown[] | null {
  if (!detail) return null;
  try {
    const parsed = JSON.parse(detail);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function mapDbError(raw: unknown, logger?: Logger): HttpException {
  const e = normalizePostgrestError(raw);
  if (e instanceof HttpException) return e;
  if (!(e instanceof PostgrestError)) return apiError('database_error');
  if (isLockTimeout(e)) return new BusyException();
  if (isDbTimeout(e)) return new DatabaseTimeoutException(false);

  // The form lifecycle refusals first: they carry the database's own name in details.reason, which the plain catalogue
  // mapping above would drop.
  const formRefusal = FORM_REFUSALS[e.message];
  if (formRefusal) {
    const fields = formErrors(e.details);
    return apiError(formRefusal, fields ? { reason: e.message, formErrors: fields } : { reason: e.message });
  }

  const mapped = DB_ERROR_CODES[e.message];
  if (mapped) return apiError(mapped);

  if (e.code === '42501' || e.status === 401 || e.status === 403) return apiError('capability_denied');
  if (e.code === '23505') return apiError('code_taken');
  if (e.code === '23502') return integrityError(e);
  if (e.code === '23503') return integrityError(e);
  if (e.code === '23514') return integrityError(e);
  if (e.code === 'P0002') return apiError('not_found');

  // A refusal the catalogue does not name is still the database's own answer: keep its name in the details rather than
  // answering a blank validation_failed the client cannot act on.
  if (e.code === '22P02' || e.code === '22023') {
    logger?.warn(`validation_failed unmapped=${e.message} code=${e.code}`);
    return apiError('validation_failed', { reason: e.message });
  }

  logger?.warn(`database_error code=${e.code ?? e.status}`);
  return new BadGatewayException('database_error');
}
