import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { MAX_SYNC_OPS, SYNC_OP_TYPES, SyncBatchDto } from './dto';
import { InspectionSyncService, toDbOp } from './sync.service';
import { PostgrestService } from '../supabase/postgrest.service';

const U = '11111111-1111-4111-8111-111111111111', T = '33333333-3333-4333-8333-333333333333', I = '44444444-4444-4444-8444-444444444444';
const op = (o: Record<string, unknown> = {}) => ({ clientOpId: U, type: 'answers', inspectionId: I, payload: {}, ...o });
const check = (ops: unknown[]) => validate(plainToInstance(SyncBatchDto, { tenantId: T, ops }), { whitelist: true, forbidNonWhitelisted: true });

describe('sync DTO (after 067)', () => {
  it('knows the findings op type', () => { expect(SYNC_OP_TYPES).toContain('findings'); });
  const F = '55555555-5555-4555-8555-555555555555';
  const fnd = { id: F, title: 't', priority: 'high' };
  it('accepts a findings op in the DB 067 shape (op, expectedRevision, findings, removeFindingIds, confirmHiddenQuestionIds)', async () => {
    expect(await check([{ clientOpId: U, op: 'findings', inspectionId: I, expectedRevision: 2, findings: [fnd], removeFindingIds: [F], confirmHiddenQuestionIds: ['q1'] }])).toHaveLength(0);
  });
  it('rejects bad findings: no id, empty or long title, bad priority, 11 photoRefs, long description, missing findings array', async () => {
    const bad = (f: Record<string, unknown>) => check([{ clientOpId: U, op: 'findings', inspectionId: I, findings: [{ ...fnd, ...f }] }]);
    expect(await bad({ id: 'x' })).not.toHaveLength(0);
    expect(await bad({ title: '' })).not.toHaveLength(0);
    expect(await bad({ title: 'a'.repeat(201) })).not.toHaveLength(0);
    expect(await bad({ priority: 'urgent' })).not.toHaveLength(0);
    expect(await bad({ photoRefs: Array.from({ length: 11 }, () => 'p') })).not.toHaveLength(0);
    expect(await bad({ photoRefs: [''] })).not.toHaveLength(0);
    expect(await bad({ photoRefs: ['a'.repeat(201)] })).not.toHaveLength(0);
    expect(await bad({ photoRefs: ['a'.repeat(200), 'b.jpg'] })).toHaveLength(0);
    expect(await bad({ description: 'a'.repeat(4001) })).not.toHaveLength(0);
    expect(await check([{ clientOpId: U, op: 'findings', inspectionId: I }])).not.toHaveLength(0);
  });
  it('limits a findings op to 100 findings and 100 removals (DB limits)', async () => {
    const mk = (n: number) => Array.from({ length: n }, (_, i) => ({ ...fnd, id: `55555555-5555-4555-8555-${String(i).padStart(12, '0')}` }));
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `66666666-6666-4666-8666-${String(i).padStart(12, '0')}`);
    const run = (o: Record<string, unknown>) => check([{ clientOpId: U, op: 'findings', inspectionId: I, findings: [fnd], ...o }]);
    expect(await run({ findings: mk(100) })).toHaveLength(0);
    expect(await run({ findings: mk(101) })).not.toHaveLength(0);
    expect(await run({ removeFindingIds: ids(100) })).toHaveLength(0);
    expect(await run({ removeFindingIds: ids(101) })).not.toHaveLength(0);
  });
  it('accepts deviceNowAtSend (ISO 8601 with Z or offset) on an op, and its absence', async () => {
    expect(await check([op({ deviceNowAtSend: '2026-11-28T00:01:02.345Z' })])).toHaveLength(0);
    expect(await check([op()])).toHaveLength(0);
  });
  it('rejects a bad deviceNowAtSend and an unknown op type', async () => {
    expect(await check([op({ deviceNowAtSend: 'yesterday' })])).not.toHaveLength(0);
    expect(await check([op({ deviceNowAtSend: '2026-11-28T00:01:02' })])).not.toHaveLength(0); // no zone
    expect(await check([op({ deviceNowAtSend: 1796000000000 })])).not.toHaveLength(0); // epoch
    expect(await check([op({ deviceNowAtSend: '2026-11-28T02:01:02+02:00' })])).toHaveLength(0);
    expect(await check([op({ type: 'nope' })])).not.toHaveLength(0);
  });
  it('still rejects unknown fields and more than the max ops', async () => {
    expect(await check([op({ surprise: 1 })])).not.toHaveLength(0);
    expect(await check(Array.from({ length: MAX_SYNC_OPS + 1 }, () => op()))).not.toHaveLength(0);
  });
  it('forwards deviceNowAtSend untouched to inspection_sync (the DB strips it before the hash)', async () => {
    const rpc = jest.fn().mockResolvedValue([{ clientOpId: U, status: 'applied' }]);
    const dto = plainToInstance(SyncBatchDto, { tenantId: T, ops: [op({ type: 'findings', findings: [], deviceNowAtSend: '2026-11-28T00:01:02Z' })] });
    await new InspectionSyncService({ rpc } as unknown as PostgrestService).sync('tok', dto);
    expect(rpc.mock.calls[0][1].p_ops[0]).toMatchObject({ op: 'findings', deviceNowAtSend: '2026-11-28T00:01:02Z' });
  });
});

describe('Title Guard, DTO layer vs flatten (top-level raw, payload trimmed)', () => {
  const padded = 'a'.repeat(300) + '  ';
  it('top-level 300 chars plus trailing spaces is refused by the DTO (raw MaxLength 300), the same string inside payload passes DTO and toDbOp', async () => {
    expect(await check([op({ type: 'start', title: padded })])).not.toHaveLength(0);
    expect(await check([op({ type: 'start', payload: { title: padded } })])).toHaveLength(0);
    const dto = plainToInstance(SyncBatchDto, { tenantId: T, ops: [op({ type: 'start', payload: { title: padded } })] });
    expect(() => toDbOp(T, dto.ops[0])).not.toThrow();
  });
});
