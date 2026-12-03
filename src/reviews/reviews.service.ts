import { parseEvidenceRefs, parseUnchangedQuestionIds } from '../common/db-detail';
import { NotImplementedException, BadGatewayException, ConflictException, ForbiddenException, HttpException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { PostgrestError, PostgrestService, BusyException, DatabaseTimeoutException, isDbTimeout, isLockTimeout, normalizePostgrestError } from '../supabase/postgrest.service';
import { ReassignDto, ReopenDto, ResubmitDto, ReviewDecisionDto } from './dto';

/**
 * Review chain, resubmission and reopen are enforced in the DB (DE, M04): stage order, submitter cannot review own inspection,
 * hybrid return routing computed from STORED answers, history rows. Expected RPCs: inspection_review_decide, inspection_resubmit, inspection_reopen.
 */
@Injectable()
export class ReviewsService {
  constructor(private readonly pg: PostgrestService) {}

  private fail(rawError: unknown): Error {
    const e = normalizePostgrestError(rawError);
    if (e instanceof HttpException) return e;
    if (!(e instanceof PostgrestError)) return e instanceof Error ? e : new Error('unknown_error');
    if (isLockTimeout(e)) return new BusyException();
    const m = e.message;
    // Names are the DB's own (062, DE contract 060-067). The DB decides; we only translate.
    if (m === 'inspection_not_found') return new NotFoundException({ code: m });
    if (m === 'inspection_revision_conflict' || m === 'inspection_review_stale' || e.code === '40001' || e.code === 'P0409') return new ConflictException({ code: 'inspection_revision_conflict' });
    if (['inspection_not_reviewable', 'inspection_not_returned', 'inspection_not_reassignable'].includes(m)) return new ConflictException({ code: m });
    if (['self_review_not_allowed', 'inspection_review_not_permitted', 'review_not_independent', 'cannot_reassign_own_inspection'].includes(m)) return new ForbiddenException({ code: m });
    // reassign (062): the DB's immutability message has spaces; the HTTP codes below are the Backend's choice (the DB only gives names and SQLSTATE).
    if (m === 'approved inspection is immutable') return new ConflictException({ code: 'inspection_approved_immutable' });
    if (m === 'inspector_unchanged') return new ConflictException({ code: m });
    if (['inspector_not_in_tenant', 'inspector_no_site_access'].includes(m)) return new UnprocessableEntityException({ code: m });
    if (['flag_unknown_question', 'flags_only_on_return', 'reason_too_short'].includes(m)) return new UnprocessableEntityException({ code: m });
    // inspection_resubmit / inspection_reopen: names not in the DB contract yet (reopen has no DB function), kept as spec only.
    // DB 075 draft (DE stack25): send refused when no independent final_reviewer exists (SY001, the api layer gives 22023 with this name).
    // DB 076 draft (DE decision, final hash pending): evidence ids in a photo/file answer. Same company and inspection, not superseded or rejected / the same id in two questions. HTTP 422 is the Backend's choice.
    if (m === 'evidence_ref_invalid' || m === 'evidence_ref_duplicate') return this.evidenceRefs(m, e.details);
    if (m === 'no_independent_reviewer') return new ConflictException({ code: m });
    // DB 076 draft: resubmit_no_real_change REPLACES reply_required_when_unchanged (076 no longer raises the old one; the old mapping stays only for a DB without 076, and the docs no longer list it). The DB detail with the unchanged flagged ids is not carried by the Backend error type, so it is not in the body.
    if (m === 'resubmit_no_real_change') return this.unchanged(e.details);
    if (m === 'reply_required_when_unchanged') return new UnprocessableEntityException({ code: m });
    if (e.code === '42501' || e.status === 401 || e.status === 403) return new ForbiddenException({ code: 'forbidden' });
    if (isDbTimeout(e)) return new DatabaseTimeoutException(true);
    return new BadGatewayException('database_error');
  }
  /** 422 {code, details: [{questionId, evidenceId?}]} (ids only, from the DB DETAIL; no details key when the DB sent none). */
  private evidenceRefs(code: string, details: string | undefined) {
    const refs = parseEvidenceRefs(details, code);
    return new UnprocessableEntityException(refs.length ? { code, details: refs } : { code });
  }
  /** 422 {code, details: {questionIds}} for the flagged questions still unchanged. */
  private unchanged(details: string | undefined) {
    const questionIds = parseUnchangedQuestionIds(details);
    return new UnprocessableEntityException(questionIds.length ? { code: 'resubmit_no_real_change', details: { questionIds } } : { code: 'resubmit_no_real_change' });
  }
  private async run<T>(p: Promise<T>): Promise<T> { try { return await p; } catch (e) { throw this.fail(e); } }

  async decide(token: string, id: string, d: ReviewDecisionDto) {
    if (d.decision !== 'return' && d.flaggedQuestionIds?.length) {
      throw new UnprocessableEntityException({ code: 'flags_only_on_return' });
    }
    return this.run(this.pg.rpc('inspection_review_decide', {
      p_id: id, p_expected_revision: d.expectedRevision, p_decision: d.decision === 'approve' ? 'approved' : 'returned', p_reason: d.reason ?? null,
      p_flagged_question_ids: d.decision === 'return' ? [...new Set(d.flaggedQuestionIds ?? [])] : null,
    }, token));
  }
  resubmit(token: string, id: string, d: ResubmitDto) {
    return this.run(this.pg.rpc('inspection_resubmit', { p_id: id, p_expected_revision: d.expectedRevision, p_reply: d.reply ?? null }, token));
  }
  /** api.inspection_reassign(p_id, p_expected_revision, p_membership_id) -> {inspectionId, inspectorMembershipId, revision}. DB 062, not on TEST. */
  reassign(token: string, id: string, d: ReassignDto) {
    return this.run(this.pg.rpc('inspection_reassign', { p_id: id, p_expected_revision: d.expectedRevision, p_membership_id: d.membershipId }, token));
  }
  /** No api.inspection_reopen exists in DB 060 to 070: answer 501 without calling the DB. Restore the RPC call (p_id, p_expected_revision, p_reason) when DE ships and the signature is verified on TEST. */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the 501 stub keeps the verified RPC signature for when DE ships it
  reopen(_token: string, _id: string, _d: ReopenDto): Promise<never> {
    return Promise.reject(new NotImplementedException({ code: 'reopen_not_available' }));
  }
}
