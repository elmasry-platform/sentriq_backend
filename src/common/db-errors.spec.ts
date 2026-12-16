import { BusyException, DatabaseTimeoutException, PostgrestError } from '../supabase/postgrest.service';
import { mapDbError } from './db-errors';
import { ERROR_SPECS } from './api-error';

const dbError = (message: string, code?: string, status = 400) => new PostgrestError(status, code, message);

describe('one translation from a database refusal to the contract error', () => {
  it.each([
    ['assignee_equals_reviewer', 400, 'assignee_equals_reviewer'],
    ['reason_required', 400, 'reason_required'],
    ['contractor_company_required', 400, 'contractor_company_required'],
    ['multiple_primary_engagements', 400, 'multiple_primary_engagements'],
    ['required_answers_missing', 400, 'required_answers_missing'],
    ['org_unit_site_mismatch', 400, 'org_unit_site_mismatch'],
    ['empty_note', 400, 'empty_note'],
    ['unknown_question', 400, 'unknown_question'],
    ['form_not_published', 400, 'form_not_published'],
    ['owner_only', 403, 'owner_only'],
    ['self_closure_forbidden', 403, 'self_closure_forbidden'],
    ['site_outside_delegation', 403, 'site_outside_delegation'],
    ['notes_only_scope_required', 403, 'notes_only_scope_required'],
    ['not_found', 404, 'not_found'],
    ['company_not_found', 404, 'company_not_found'],
    ['template_not_found', 404, 'template_not_found'],
    ['stale_revision', 409, 'stale_revision'],
    ['revision_conflict', 409, 'stale_revision'],
    ['invalid_transition', 409, 'invalid_transition'],
    ['code_taken', 409, 'code_taken'],
    ['email_exists', 409, 'email_exists'],
    ['invitation_pending', 409, 'invitation_pending'],
    ['not_resendable', 409, 'not_resendable'],
    ['scope_not_grantable', 409, 'scope_not_grantable'],
    ['published_immutable', 409, 'published_immutable'],
    ['already_published', 409, 'already_published'],
    ['already_submitted', 409, 'already_submitted'],
    ['inspection_not_in_progress', 409, 'inspection_not_in_progress'],
    ['duplicate_action', 409, 'duplicate_action'],
    ['copy_conflict', 409, 'copy_conflict'],
    ['cannot_deactivate_owner', 409, 'cannot_deactivate_owner'],
    ['entitlement_inactive', 422, 'entitlement_inactive'],
  ])('%s becomes %i %s', (dbName, status, code) => {
    const e = mapDbError(dbError(dbName));
    expect(e.getStatus()).toBe(status);
    expect(e.getResponse()).toMatchObject({ code });
    expect((e.getResponse() as { messageAr: string }).messageAr).toMatch(/[\u0600-\u06FF]/);
  });

  it('a permission SQLSTATE is capability_denied, not a 502', () => {
    expect(mapDbError(dbError('permission denied for function hse_action_create', '42501', 403)).getStatus()).toBe(403);
  });

  it('uniqueness and foreign-key SQLSTATEs answer the codes the UI has text for', () => {
    expect(mapDbError(dbError('duplicate key', '23505', 409)).getResponse()).toMatchObject({ code: 'code_taken' });
    expect(mapDbError(dbError('fk violation', '23503', 400)).getResponse()).toMatchObject({ code: 'validation_failed' });
    expect(mapDbError(dbError('check violation', '23514', 400)).getResponse()).toMatchObject({ code: 'validation_failed' });
  });

  it('a lock timeout is 503 busy_retry and a call timeout is 504 database_timeout', () => {
    expect(mapDbError(dbError('lock', '55P03', 500))).toBeInstanceOf(BusyException);
    expect(mapDbError(dbError('db_call_timeout', 'timeout', 504))).toBeInstanceOf(DatabaseTimeoutException);
  });

  it('an unmapped name is a logged 502 database_error, never a guess', () => {
    const warn = jest.fn();
    const e = mapDbError(dbError('some_new_rule', 'P0001', 400), { warn } as never);
    expect(e.getStatus()).toBe(502);
    expect(warn).toHaveBeenCalled();
  });

  it('a plain Error is a 502, and an HttpException passes through untouched', () => {
    expect(mapDbError(new Error('boom')).getStatus()).toBe(502);
    const original = mapDbError(dbError('not_found'));
    expect(mapDbError(original)).toBe(original);
  });

  it('every mapped code has an Arabic message in the catalogue', () => {
    for (const code of ['assignee_equals_reviewer', 'owner_only', 'self_closure_forbidden', 'stale_revision', 'entitlement_inactive']) {
      expect((ERROR_SPECS as Record<string, { messageAr: string }>)[code].messageAr).toMatch(/[\u0600-\u06FF]/);
    }
  });
});
