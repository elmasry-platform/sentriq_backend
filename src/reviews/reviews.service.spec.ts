import { ConflictException, HttpException, ForbiddenException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { ReviewsService } from './reviews.service';
import { PostgrestError, PostgrestService } from '../supabase/postgrest.service';

const U = '11111111-1111-4111-8111-111111111111';
const mk = (rpc: jest.Mock) => new ReviewsService({ rpc } as unknown as PostgrestService);
const err = (m: string, code = '22023', status = 400) => jest.fn().mockRejectedValue(new PostgrestError(status, code, m));
describe('ReviewsService', () => {
  it('forwards token, revision and decision', async () => {
    const rpc = jest.fn().mockResolvedValue({});
    await mk(rpc).decide('tokA', U, { expectedRevision: 2, decision: 'return', reason: 'fix photos', flaggedQuestionIds: ['q1', 'q1'] });
    expect(rpc).toHaveBeenCalledWith('inspection_review_decide', { p_id: U, p_expected_revision: 2, p_decision: 'returned', p_reason: 'fix photos', p_flagged_question_ids: ['q1'] }, 'tokA');
  });
  it('approve without a reason sends null reason and no flags', async () => {
    const rpc = jest.fn().mockResolvedValue({});
    await mk(rpc).decide('t', U, { expectedRevision: 1, decision: 'approve' });
    expect(rpc).toHaveBeenCalledWith('inspection_review_decide', { p_id: U, p_expected_revision: 1, p_decision: 'approved', p_reason: null, p_flagged_question_ids: null }, 't');
  });
  it('flags are refused on approve (422) and empty flag list on return is allowed', async () => {
    await expect(mk(jest.fn()).decide('t', U, { expectedRevision: 1, decision: 'approve', flaggedQuestionIds: ['q1'] })).rejects.toBeInstanceOf(UnprocessableEntityException);
    const rpc = jest.fn().mockResolvedValue({});
    await mk(rpc).decide('t', U, { expectedRevision: 1, decision: 'return', reason: 'please redo', flaggedQuestionIds: [] });
    expect(rpc.mock.calls[0][1].p_flagged_question_ids).toEqual([]);
  });
  it('sends exactly the DB decision strings: approve -> "approved", return -> "returned"', async () => {
    const rpc = jest.fn().mockResolvedValue({});
    await mk(rpc).decide('t', U, { expectedRevision: 1, decision: 'approve' });
    await mk(rpc).decide('t', U, { expectedRevision: 1, decision: 'return', reason: 'fix it' });
    expect(rpc.mock.calls.map((c) => c[1].p_decision)).toEqual(['approved', 'returned']);
  });
  it.each([
    ['inspection_not_reviewable', '22023', 409], ['self_review_not_allowed', '42501', 403], ['inspection_review_not_permitted', '42501', 403],
    ['flag_unknown_question', '22023', 422], ['flags_only_on_return', '22023', 422], ['reason_too_short', '22023', 422],
    ['inspection_not_returned', '22023', 409], ['inspection_not_reassignable', '22023', 409], ['inspection_not_found', '22023', 404], ['inspection_revision_conflict', 'P0409', 409], ['inspection_review_stale', 'P0409', 409],
  ])('DB error %s (%s) -> HTTP %i', async (m, code, http) => {
    const e = (await mk(err(m, code)).decide('t', U, { expectedRevision: 1, decision: 'approve', reason: 'all good' }).catch((x: unknown) => x)) as HttpException;
    expect(e.getStatus()).toBe(http);
  });
  it('stale review: body code is inspection_revision_conflict for P0409, 40001 and the new message', async () => {
    const d = { expectedRevision: 1, decision: 'approve' as const, reason: 'all good' };
    for (const [m, c] of [['inspection_review_stale', 'P0409'], ['inspection_review_stale', '40001'], ['whatever', 'P0409']]) {
      const e = (await mk(err(m, c)).decide('t', U, d).catch((x: unknown) => x)) as HttpException;
      expect(e).toBeInstanceOf(ConflictException);
      expect(e.getResponse()).toEqual({ code: 'inspection_revision_conflict' });
    }
  });
  it('names the DB never raises are not mapped (they become 502)', async () => {
    const d = { expectedRevision: 1, decision: 'approve' as const, reason: 'all good' };
    for (const m of ['inspection_not_in_review', 'reviewer_must_differ_from_submitter', 'review_stage_not_allowed', 'flagged_questions_only', 'review_stage_out_of_order']) {
      const e = (await mk(err(m)).decide('t', U, d).catch((x: unknown) => x)) as HttpException;
      expect(e.getStatus()).toBe(502);
    }
  });
  it('flags_only_on_return is also checked before the call (422)', async () => {
    const e = (await mk(jest.fn()).decide('t', U, { expectedRevision: 1, decision: 'approve', flaggedQuestionIds: ['q'] }).catch((x: unknown) => x)) as HttpException;
    expect(e.getResponse()).toEqual({ code: 'flags_only_on_return' });
  });
  it('unchanged resubmission without a reply is 422', async () => {
    await expect(mk(err('reply_required_when_unchanged')).resubmit('t', U, { expectedRevision: 1, reply: '' })).rejects.toBeInstanceOf(UnprocessableEntityException);
  });
  it('reopen: no DB function exists (DB 060 to 070): 501 reopen_not_available and the DB is never called', async () => {
    const rpc = jest.fn();
    const e = (await mk(rpc).reopen('tokA', U, { expectedRevision: 1, reason: 'new evidence found' }).catch((x: unknown) => x)) as HttpException;
    expect(e.getStatus()).toBe(501);
    expect(e.getResponse()).toEqual({ code: 'reopen_not_available' });
    expect(rpc).not.toHaveBeenCalled();
  });
  it('resubmit: inspection_not_returned is 409, inspection_not_found 404, reply_required_when_unchanged 422 (not 502)', async () => {
    const run = async (m: string, c: string) => (await mk(err(m, c)).resubmit('t', U, { expectedRevision: 1 }).catch((x: unknown) => x)) as HttpException;
    expect((await run('inspection_not_returned', '22023')).getStatus()).toBe(409);
    expect((await run('inspection_not_found', '22023')).getStatus()).toBe(404);
    expect((await run('reply_required_when_unchanged', '23514')).getStatus()).toBe(422);
  });
  it('reassign sends the membership id (not a user id) and maps the DB errors', async () => {
    const rpc = jest.fn().mockResolvedValue({ inspectionId: U, inspectorMembershipId: U, revision: 3 });
    await mk(rpc).reassign('tokR', U, { expectedRevision: 2, membershipId: U });
    expect(rpc).toHaveBeenCalledWith('inspection_reassign', { p_id: U, p_expected_revision: 2, p_membership_id: U }, 'tokR');
    const run = (m: string, code = '22023') => mk(err(m, code)).reassign('t', U, { expectedRevision: 1, membershipId: U }).catch((x) => x);
    expect(await run('inspection_not_found')).toBeInstanceOf(NotFoundException);
    expect(await run('inspection_revision_conflict', 'P0409')).toBeInstanceOf(ConflictException);
    for (const m of ['approved inspection is immutable', 'inspection_not_reassignable', 'inspector_unchanged']) expect(await run(m, '23514')).toBeInstanceOf(ConflictException);
    expect(await run('cannot_reassign_own_inspection', '42501')).toBeInstanceOf(ForbiddenException);
    for (const m of ['inspector_not_in_tenant', 'inspector_no_site_access']) expect(await run(m)).toBeInstanceOf(UnprocessableEntityException);
    expect(((await run('approved inspection is immutable', '23514')) as ConflictException).getResponse()).toMatchObject({ code: 'inspection_approved_immutable' });
  });
});
