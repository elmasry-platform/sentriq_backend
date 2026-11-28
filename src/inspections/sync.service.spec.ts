import { BadGatewayException, ConflictException, ForbiddenException } from '@nestjs/common';
import { InspectionSyncService, toDbOp } from './sync.service';
import { PostgrestError, PostgrestService } from '../supabase/postgrest.service';

const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', T = '33333333-3333-4333-8333-333333333333';
const op = (id: string) => ({ clientOpId: id, type: 'submit' as const, inspectionId: T, payload: {} });
const svc = (rpc: jest.Mock) => new InspectionSyncService({ rpc } as unknown as PostgrestService);

describe('InspectionSyncService', () => {
  it('forwards the caller token and the whole batch to the DB RPC', async () => {
    const rpc = jest.fn().mockResolvedValue({ results: [{ clientOpId: A, status: 'applied' }] });
    await svc(rpc).sync('tokA', { tenantId: T, ops: [op(A)] });
    expect(rpc).toHaveBeenCalledWith('inspection_sync', { p_ops: [expect.objectContaining({ clientOpId: A, op: 'submit', tenantId: T, inspectionId: T })] }, 'tokA');
    expect(Object.keys(rpc.mock.calls[0][1])).toEqual(['p_ops']); // the DB function has ONE argument
  });
  it('returns one result per op in request order; retry returns duplicate', async () => {
    const rpc = jest.fn().mockResolvedValue({ results: [{ clientOpId: B, status: 'duplicate' }, { clientOpId: A, status: 'applied' }] });
    const out = await svc(rpc).sync('t', { tenantId: T, ops: [op(A), op(B)] });
    expect(out.results.map((r) => [r.clientOpId, r.status])).toEqual([[A, 'applied'], [B, 'duplicate']]);
  });
  it('never reports a missing op as applied', async () => {
    const out = await svc(jest.fn().mockResolvedValue({ results: [] })).sync('t', { tenantId: T, ops: [op(A)] });
    expect(out.results[0]).toMatchObject({ status: 'rejected', reason: 'server_no_result' });
  });
  it('keeps known rejection reasons and normalises unknown ones', async () => {
    const rpc = jest.fn().mockResolvedValue({ results: [
      { clientOpId: A, status: 'rejected', reason: 'payload_mismatch' },
      { clientOpId: B, status: 'rejected', reason: 'internal secret text' },
    ] });
    const out = await svc(rpc).sync('t', { tenantId: T, ops: [op(A), op(B)] });
    expect(out.results[0].reason).toBe('payload_mismatch');
    expect(out.results[1].reason).toBe('server_conflict');
  });
  it('maps RLS denial to 403 and other failures to generic 502', async () => {
    await expect(svc(jest.fn().mockRejectedValue(new PostgrestError(403, '42501', 'x'))).sync('t', { tenantId: T, ops: [op(A)] })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc(jest.fn().mockRejectedValue(new PostgrestError(500, 'XX', 'x'))).sync('t', { tenantId: T, ops: [op(A)] })).rejects.toBeInstanceOf(BadGatewayException);
  });
  it('a stale review error (P0409, inspection_review_stale) raised by the sync RPC is 409 inspection_revision_conflict, not 502', async () => {
    const rpc = jest.fn().mockRejectedValue(new PostgrestError(400, 'P0409', 'inspection_review_stale'));
    const e = await svc(rpc).sync('t', { tenantId: T, ops: [op(A)] }).catch((x) => x);
    expect(e).toBeInstanceOf(ConflictException);
    expect((e as ConflictException).getResponse()).toEqual({ code: 'inspection_revision_conflict' });
  });
  it('maps the public op to the flat DB op: type -> op, tenantId in every op, payload to the top level, reserved keys win, clientMeta dropped', () => {
    const o = toDbOp(T, { clientOpId: A, type: 'answers', inspectionId: B, payload: { answers: { q1: 'x' }, expectedRevision: 3, op: 'evil', tenantId: 'evil', clientOpId: 'evil' }, clientMeta: { a: 1 }, deviceNowAtSend: '2026-11-28T00:00:00Z' } as never);
    expect(o).toEqual({ answers: { q1: 'x' }, expectedRevision: 3, clientOpId: A, op: 'answers', tenantId: T, inspectionId: B, deviceNowAtSend: '2026-11-28T00:00:00Z' });
  });
  it('findings op (DB 067 shape) is sent flat and a per-op tenantId is kept', () => {
    const F = '55555555-5555-4555-8555-555555555555';
    const o = toDbOp(T, { clientOpId: A, op: 'findings', inspectionId: B, expectedRevision: 4, findings: [{ id: F, title: 't', priority: 'high' }], removeFindingIds: [], confirmHiddenQuestionIds: ['q2'] } as never);
    expect(o).toEqual({ clientOpId: A, op: 'findings', tenantId: T, inspectionId: B, expectedRevision: 4, findings: [{ id: F, title: 't', priority: 'high' }], removeFindingIds: [], confirmHiddenQuestionIds: ['q2'] });
  });
  // Built from DE's description of 067 (message relayed by main), NOT yet from a real DB log: replace with a captured response when DE supplies one.
  it('DB response shape {results:[...]}: applied findings result and rejected validation errors pass through; DB reasons are not hidden', async () => {
    const rpc = jest.fn().mockResolvedValue({ results: [
      { clientOpId: A, status: 'applied', revision: 5, findingIds: ['f1'], removedFindingIds: [] },
      { clientOpId: B, status: 'rejected', reason: 'validation_failed', errors: [{ code: 'finding_title_invalid', question_id: 'q1', detail: 'x' }] },
      { clientOpId: T, status: 'rejected', reason: 'revision_conflict' },
    ] });
    const out = await svc(rpc).sync('t', { tenantId: T, ops: [op(A), op(B), op(T)] });
    expect(out.results[0]).toMatchObject({ status: 'applied', revision: 5, findingIds: ['f1'] });
    expect(out.results[1]).toMatchObject({ reason: 'validation_failed', errors: [{ code: 'finding_title_invalid' }] });
    for (const r of ['revision_conflict', 'inspection_returned', 'not_permitted', 'previous_op_rejected', 'op_not_supported', 'op_malformed']) {
      const o = await svc(jest.fn().mockResolvedValue({ results: [{ clientOpId: A, status: 'rejected', reason: r }] })).sync('t', { tenantId: T, ops: [op(A)] });
      expect(o.results[0].reason).toBe(r);
    }
  });
});
