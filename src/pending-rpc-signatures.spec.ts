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
import { PlatformCompaniesService } from './platform/companies.service';
import { PlatformOperatorsService } from './platform/operators.service';
import { SitesService } from './sites/sites.service';
import { OrgUnitsService } from './structure/org-units.service';
import { PeopleService } from './structure/people.service';
import { EngagementsService } from './structure/engagements.service';
import { AccessService } from './access/access.service';
import { FormJourneyService } from './forms/journey.service';
import { FindingsService } from './findings/findings.service';
import { InspectionJourneyService } from './inspections/journey.service';
import { JourneyReportsService } from './reports/journey.service';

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

  // The journey surface: every new function, exercised through the service that calls it.
  const companies = new PlatformCompaniesService(pg);
  await go(companies.provision('t', { name: 'N', code: 'NSM-01', superadminName: 'S', superadminEmail: 's@example.com' } as never, 'idem-key-0001'));
  await go(companies.update('t', U, { name: 'N' } as never));
  await go(companies.setStatus('t', U, { status: 'active', reason: 'annual review' } as never));
  await go(companies.patchEntitlement('t', U, U, { state: 'enabled' } as never));
  await go(companies.createException('t', U, { targetPersonId: U, capabilityName: 'publish_forms', rationale: 'governance review', expiresDate: '2099-12-31' } as never));
  const ops = new PlatformOperatorsService(pg);
  await go(ops.addOperator('t', { name: 'S', email: 's@example.com' } as never));
  await go(ops.setOperatorStatus('t', U, { status: 'deactivated' } as never));
  await go(ops.issueInvitation('t', { recipientName: 'R', email: 'r@example.com', companyId: U, roleScope: 'company_admin' } as never, 'idem-key-0002'));
  await go(ops.setInvitationStatus('t', U, { status: 'revoked' } as never));
  await go(new SitesService(pg).create('t', U, { name: 'Site', code: 'QA-S1' } as never));
  await go(new SitesService(pg).update('t', U, U, { name: 'Site' } as never));
  const units = new OrgUnitsService(pg);
  await go(units.create('t', U, { code: 'OU-1', name: 'Unit' } as never));
  await go(units.update('t', U, U, { name: 'Unit' } as never));
  await go(units.setSites('t', U, U, { siteIds: [] } as never));
  const people = new PeopleService(pg);
  await go(people.create('t', U, { name: 'P', email: 'p@example.com', membershipRole: 'worker' } as never));
  await go(people.setStatus('t', U, U, { status: 'suspended' } as never));
  const engagements = new EngagementsService(pg);
  await go(engagements.create('t', U, { personId: U, type: 'direct_employee', siteId: U, orgUnitId: U, startDate: '2026-12-01' } as never));
  await go(engagements.update('t', U, U, { revision: 1, status: 'ended' } as never));
  await go(engagements.addNote('t', U, U, { text: 'note' } as never));
  const access = new AccessService(pg);
  await go(access.updateRule('t', U, U, { rule: 'denied', explicitDenyReason: 'separation of duties' } as never));
  await go(access.createInvitation('t', U, { recipientName: 'R', email: 'r@example.com', roleLabel: 'Inspector' } as never));
  await go(access.resendInvitation('t', U, U));
  const forms = new FormJourneyService(pg);
  await go(forms.fromTemplate('t', U, { templateId: U } as never));
  await go(forms.publish('t', U, 2));
  await go(new FindingsService(pg).setStatus('t', U, U, { status: 'under_review', note: 'reviewing', revision: 1 } as never));
  await go(a.create('t', { findingId: U, assigneeId: U, reviewerId: '22222222-2222-4222-8222-222222222222', scopeDescriptionEn: 'scope', priority: 'high', dueDate: '2026-12-31' } as never));
  await go(a.transition('t', U, { to: 'in_progress', revision: 1 } as never));
  const inspections = new InspectionJourneyService(pg);
  await go(inspections.start('t', U, U, { formId: U, siteId: U } as never));
  await go(inspections.saveResponses('t', U, { responses: [], revision: 1 } as never));
  await go(inspections.submit('t', U, { responses: [], revision: 1 } as never));
  const journey = new JourneyReportsService(pg);
  await go(journey.companyHome('t', U));
  await go(journey.hseOverview('t', U, U));
  await go(journey.csv('t', U, 'inspections', U));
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
