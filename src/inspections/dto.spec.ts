import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { MAX_SYNC_OPS, SYNC_OP_TYPES, SyncBatchDto } from './dto';
import { InspectionSyncService } from './sync.service';
import { PostgrestService } from '../supabase/postgrest.service';

const U = '11111111-1111-4111-8111-111111111111', T = '33333333-3333-4333-8333-333333333333', I = '44444444-4444-4444-8444-444444444444';
const op = (o: Record<string, unknown> = {}) => ({ clientOpId: U, type: 'answers', inspectionId: I, payload: {}, ...o });
const check = (ops: unknown[]) => validate(plainToInstance(SyncBatchDto, { tenantId: T, ops }), { whitelist: true, forbidNonWhitelisted: true });

describe('sync DTO (after 067)', () => {
  it('knows the findings op type', () => { expect(SYNC_OP_TYPES).toContain('findings'); });
  it('accepts a findings op', async () => { expect(await check([op({ type: 'findings', payload: { findings: [{ questionId: 'q1' }] } })])).toHaveLength(0); });
  it('accepts deviceNowAtSend (ISO 8601) on an op, and its absence', async () => {
    expect(await check([op({ deviceNowAtSend: '2026-11-28T00:01:02.345Z' })])).toHaveLength(0);
    expect(await check([op()])).toHaveLength(0);
  });
  it('rejects a bad deviceNowAtSend and an unknown op type', async () => {
    expect(await check([op({ deviceNowAtSend: 'yesterday' })])).not.toHaveLength(0);
    expect(await check([op({ type: 'nope' })])).not.toHaveLength(0);
  });
  it('still rejects unknown fields and more than the max ops', async () => {
    expect(await check([op({ surprise: 1 })])).not.toHaveLength(0);
    expect(await check(Array.from({ length: MAX_SYNC_OPS + 1 }, () => op()))).not.toHaveLength(0);
  });
  it('forwards deviceNowAtSend untouched to inspection_sync (the DB strips it before the hash)', async () => {
    const rpc = jest.fn().mockResolvedValue([{ clientOpId: U, status: 'applied' }]);
    const dto = plainToInstance(SyncBatchDto, { tenantId: T, ops: [op({ type: 'findings', deviceNowAtSend: '2026-11-28T00:01:02Z' })] });
    await new InspectionSyncService({ rpc } as unknown as PostgrestService).sync('tok', dto);
    expect(rpc.mock.calls[0][1].p_ops[0]).toMatchObject({ type: 'findings', deviceNowAtSend: '2026-11-28T00:01:02Z' });
  });
});
