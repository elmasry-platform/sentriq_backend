import { readFileSync } from 'fs';
import { join } from 'path';
import { PostgrestService } from './supabase/postgrest.service';
import { ReviewsService } from './reviews/reviews.service';
import { SchedulesService } from './schedules/schedules.service';
import { EvidenceService } from './evidence/evidence.service';
import { InspectionSyncService } from './inspections/sync.service';
import { ActionsService } from './actions/actions.service';
import { DashboardService } from './reports/dashboard.service';
import { ReportsService } from './reports/reports.service';

type Sig = { verified: boolean; required: string[]; optional: string[]; sent: string[] };
const sigs = JSON.parse(readFileSync(join(__dirname, '../test/fixtures-rpc-signatures-pending.json'), 'utf8')).functions as Record<string, Sig>;
const U = '11111111-1111-4111-8111-111111111111';
const rec: Record<string, Record<string, unknown>> = {};
const record = async (fn: string, args: Record<string, unknown>) => {
  rec[fn] = args;
  if (fn === 'inspection_sync') return { results: [] };
  if (fn === 'evidence_get_download') return { storageKey: 'p' };
  return null;
};
const rpc = jest.fn(record);
// The findings, actions, dashboard and report routes go through rpcSingle; both are recorded the same way.
const rpcSingle = jest.fn(record);
const pg = { rpc, rpcSingle, select: jest.fn() } as unknown as PostgrestService;
const storage = { signedDownloadUrl: jest.fn() } as never;

beforeAll(async () => {
  const go = (p: Promise<unknown>) => p.catch(() => undefined);
  const r = new ReviewsService(pg);
  await go(r.decide('t', U, { expectedRevision: 1, decision: 'return', reason: 'r', flaggedQuestionIds: ['q'] } as never));
  await go(r.resubmit('t', U, { expectedRevision: 1, reply: 'x' } as never));
  await go(r.reassign('t', U, { expectedRevision: 1, membershipId: U } as never));
  const s = new SchedulesService(pg);
  await go(s.create('t', { tenantId: U, siteId: U, templateId: U, title: 't', frequency: 'daily', startDate: '2026-12-01', timezone: 'Africa/Cairo', dueAfterDays: 1, inspectorMembershipId: U } as never));
  await go(s.cancel('t', U, { expectedRevision: 1, reason: 'r' } as never));
  await go(s.reassign('t', U, { expectedRevision: 1, membershipId: U } as never));
  await go(s.upgrade('t', U, { expectedRevision: 1 } as never));
  const e = new EvidenceService(pg, storage);
  await go(e.createIntent('t', { tenantId: U, clientEvidenceId: U, linkedType: 'inspection', linkedId: U, fileName: 'a.jpg', mimeType: 'image/jpeg', bytes: 10 } as never));
  await go(e.confirm('t', U, { tenantId: U, sha256: 'a'.repeat(64) } as never));
  await go(e.download('t', U, U));
  await go(e.discard('t', U, { tenantId: U } as never));
  await go(new InspectionSyncService(pg).sync('t', { tenantId: U, ops: [{ clientOpId: U, type: 'submit', inspectionId: U, payload: {} }] } as never));
  // PR #45's six functions, exercised through the services that call them.
  const a = new ActionsService(pg);
  await go(a.create('t', { tenantId: U, findingId: U, ownerMembershipId: U } as never));
  await go(a.update('t', U, { tenantId: U, expectedRevision: 1, status: 'in_progress' } as never));
  await go(a.comment('t', U, { tenantId: U, comment: 'note' } as never));
  await go(new DashboardService(pg).summary('t', U));
  const rep = new ReportsService(pg);
  await go(rep.findings('t', { tenantId: U, siteId: U, from: '2026-11-01T00:00:00Z', to: '2026-12-01T00:00:00Z' }));
  await go(rep.actions('t', { tenantId: U, siteId: U, from: '2026-11-01T00:00:00Z', to: '2026-12-01T00:00:00Z' }));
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
