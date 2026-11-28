import { readFileSync } from 'fs';
import { join } from 'path';
import { PostgrestService } from './supabase/postgrest.service';
import { ReviewsService } from './reviews/reviews.service';
import { SchedulesService } from './schedules/schedules.service';
import { EvidenceService } from './evidence/evidence.service';
import { InspectionSyncService } from './inspections/sync.service';

type Sig = { verified: boolean; required: string[]; optional: string[]; sent: string[] };
const sigs = JSON.parse(readFileSync(join(__dirname, '../test/fixtures-rpc-signatures-pending.json'), 'utf8')).functions as Record<string, Sig>;
const U = '11111111-1111-4111-8111-111111111111';
const rec: Record<string, Record<string, unknown>> = {};
const rpc = jest.fn(async (fn: string, args: Record<string, unknown>) => { rec[fn] = args; return fn === 'inspection_sync' ? { results: [] } : fn === 'evidence_get_download' ? { scanStatus: 'pending' } : null; });
const pg = { rpc, select: jest.fn() } as unknown as PostgrestService;
const storage = { signedDownloadUrl: jest.fn() } as never;

beforeAll(async () => {
  const go = (p: Promise<unknown>) => p.catch(() => undefined);
  const r = new ReviewsService(pg);
  await go(r.decide('t', U, { expectedRevision: 1, decision: 'return', reason: 'r', flaggedQuestionIds: ['q'] } as never));
  await go(r.resubmit('t', U, { expectedRevision: 1, reply: 'x' } as never));
  await go(r.reassign('t', U, { expectedRevision: 1, membershipId: U } as never));
  await go(r.reopen('t', U, { expectedRevision: 1, reason: 'r' } as never));
  const s = new SchedulesService(pg);
  await go(s.create('t', { tenantId: U, siteId: U, templateId: U, title: 't', frequency: 'daily', startDate: '2026-12-01', timezone: 'Africa/Cairo', dueAfterDays: 1, inspectorMembershipId: U } as never));
  await go(s.cancel('t', U, { expectedRevision: 1, reason: 'r' } as never));
  await go(s.reassign('t', U, { expectedRevision: 1, membershipId: U } as never));
  await go(s.upgrade('t', U, { expectedRevision: 1 } as never));
  const e = new EvidenceService(pg, storage);
  await go(e.createIntent('t', { tenantId: U, clientEvidenceId: U, inspectionId: U, questionId: 'q', fileName: 'a.jpg', mimeType: 'image/jpeg', bytes: 10, sha256: 'a'.repeat(64) } as never));
  await go(e.confirm('t', U, { sha256: 'a'.repeat(64) } as never));
  await go(e.download('t', U));
  await go(e.discard('t', U, { tenantId: U } as never));
  await go(new InspectionSyncService(pg).sync('t', { tenantId: U, ops: [{ clientOpId: U, type: 'submit', inspectionId: U, payload: {} }] } as never));
});

describe('RPC argument names match the DB signatures (functions not yet on TEST)', () => {
  for (const [fn, s] of Object.entries(sigs)) {
    const t = s.verified ? it : it.skip; // skipped until the signature is filled in from the DE migration
    t(`${fn}`, () => {
      const args = rec[fn];
      expect(args).toBeDefined();
      const known = [...s.required, ...s.optional];
      for (const k of Object.keys(args)) expect({ fn, k, known: known.includes(k) }).toEqual({ fn, k, known: true });
      for (const k of s.required) expect({ fn, k, sent: k in args }).toEqual({ fn, k, sent: true });
    });
  }
  it('the API sends exactly the arguments the fixture records as sent (keeps the fixture honest)', () => {
    for (const [fn, s] of Object.entries(sigs)) expect({ fn, keys: Object.keys(rec[fn] ?? {}).sort() }).toEqual({ fn, keys: [...s.sent].sort() });
  });
});
