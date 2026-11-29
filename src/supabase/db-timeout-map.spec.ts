import { PostgrestError } from './postgrest.service';
import { InspectionReadService } from '../inspections/read.service';
import { SchedulesService } from '../schedules/schedules.service';
import { ReviewsService } from '../reviews/reviews.service';
import { EvidenceService } from '../evidence/evidence.service';
import { CapabilitiesService } from '../capabilities/capabilities.service';
import { InspectionSyncService } from '../inspections/sync.service';

/** A DB call timeout (PostgrestError 504 'timeout') must answer 504 database_timeout on every route family, not 502 database_error. Mocked only: no real database. */
const timeout = () => new PostgrestError(504, 'timeout', 'db_call_timeout');
const rejecting = () => ({ select: jest.fn().mockRejectedValue(timeout()), rpc: jest.fn().mockRejectedValue(timeout()), rpcSingle: jest.fn().mockRejectedValue(timeout()) });
const body = async (p: Promise<unknown>) => { const e = (await p.then(() => null, (x) => x)) as { getStatus(): number; getResponse(): unknown }; return [e.getStatus(), e.getResponse()]; };

describe('database timeout mapping (mocked only)', () => {
  it('read routes: 504 database_timeout without outcomeUnknown', async () => {
    const s = new InspectionReadService(rejecting() as never);
    expect(await body(s.list('t', { tenantId: 'x' } as never))).toEqual([504, { code: 'database_timeout' }]);
    expect(await body(s.get('t', 'id'))).toEqual([504, { code: 'database_timeout' }]);
  });
  it('write routes: 504 database_timeout with outcomeUnknown true', async () => {
    const expected = [504, { code: 'database_timeout', outcomeUnknown: true }];
    expect(await body(new SchedulesService(rejecting() as never).cancel('t', 's', { expectedRevision: 1, reason: 'abcde' } as never))).toEqual(expected);
    expect(await body(new ReviewsService(rejecting() as never).decide('t', 'i', { expectedRevision: 1, decision: 'approve' } as never))).toEqual(expected);
    expect(await body(new EvidenceService(rejecting() as never, {} as never).discard('t', 'e', { tenantId: 'x' } as never))).toEqual(expected);
    expect(await body(new InspectionSyncService(rejecting() as never).sync('t', { tenantId: 'x', ops: [] } as never))).toEqual(expected);
  });
  it('/v1/authorize and capabilities: 504 database_timeout (read, no outcomeUnknown)', async () => {
    const c = new CapabilitiesService(rejecting() as never);
    expect(await body(c.authorize('t', { tenantId: 'x', permissionKey: 'k', action: 'a' }))).toEqual([504, { code: 'database_timeout' }]);
  });
  it('an unknown DB error stays 502 database_error', async () => {
    const s = new InspectionReadService({ select: jest.fn().mockRejectedValue(new PostgrestError(500, 'XX000', 'boom')) } as never);
    expect((await body(s.get('t', 'id')))[0]).toBe(502);
  });
});
