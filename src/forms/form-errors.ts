import {
  BadGatewayException, ConflictException, GatewayTimeoutException, ForbiddenException, HttpException, NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { BusyException, isLockTimeout, normalizePostgrestError, PostgrestError } from '../supabase/postgrest.service';

/** Maps database form_* error names to stable API errors. The DB decides; we only translate. */
export function mapFormError(rawError: unknown): Error {
  const error = normalizePostgrestError(rawError);
  if (!(error instanceof PostgrestError)) return error as Error;
  if (isLockTimeout(error)) return new BusyException();
  // Our own call timeout. For a write the change may still have been applied: the caller must re-read before retrying.
  if (error.status === 504 && error.code === 'timeout') return new GatewayTimeoutException({ code: 'database_timeout', outcomeUnknown: true });
  const m = error.message;
  // DB 064: a lock wait gave up (the statement did not run). Same answer as a lock timeout, mapped by name as well as by SQLSTATE.
  if (m === 'form_locked_try_again') return new BusyException();
  const body = (code: string, extra: Record<string, unknown> = {}) => ({ code, ...extra });
  if (m === 'form_revision_conflict') return new ConflictException(body('form_revision_conflict'));
  if (m === 'form_locked_in_approval') return new HttpException(body('form_locked_in_approval'), 423);
  if (['form_status_transition_not_allowed', 'form_status_unchanged', 'form_content_change_requires_draft', 'form_insert_must_be_draft', 'form_not_in_approval', 'form_unretire_version_mismatch'].includes(m)) {
    return new ConflictException(body(m));
  }
  if (m === 'form_approver_must_differ_from_author') {
    // DB 071 adds a HINT sentence: pass it through as a clear message (code stays stable for the UI).
    return new ForbiddenException(error.hint ? body(m, { message: error.hint }) : body(m));
  }
  if (['form_publish_requires_approval', 'form_not_permitted', 'form_approve_not_permitted', 'form_retire_not_permitted', 'form_unretire_not_permitted'].includes(m)) {
    return new ForbiddenException(body(m));
  }
  if (m === 'form_validation_failed') return new UnprocessableEntityException(body(m));
  if (['question_type_not_supported', 'definition_too_large', 'too_many_questions'].includes(m)) {
    return new UnprocessableEntityException(body(m));
  }
  if (m === 'form_change_note_required' || m === 'form_return_reason_required' || m === 'form_reason_required') {
    return new UnprocessableEntityException(body(m));
  }
  if (m === 'form_not_found' || m === 'form_version_not_found') return new NotFoundException(body(m));
  if (error.code === '42501' || error.status === 401 || error.status === 403) return new ForbiddenException(body('forbidden'));
  return new BadGatewayException('database_error');
}
