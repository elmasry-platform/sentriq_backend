import request from 'supertest';
import { buildApp, Harness } from '../../test/harness';
import { PostgrestError } from '../supabase/postgrest.service';
import { METRIC_DEFINITIONS, REPORT_COLUMNS } from './journey.service';

const T = '33333333-3333-4333-8333-333333333333';
const S = '2f42ca82-3c8d-45ac-8565-1eeb13e44ae3';

const companyHome = {
  asOfDate: '2026-12-15',
  readiness: { steps: [{ number: '01', key: 'profile', titleEn: 'Company profile', titleAr: 'ملف الشركة', detailEn: 'Complete', detailAr: 'مكتمل', status: 'complete', ctaEn: 'Open', ctaAr: 'فتح', route: '/company/home' }], completedCount: 3, totalCount: 7, percentage: 43 },
  siteRollups: [{ siteId: S, code: 'NSM-PN', name: 'Plant North', orgUnitLinkCount: 2, peopleCount: 18, supervisorCoveragePct: 100, openFindingsCount: 3, cohortInspectionsTotal: 6, cohortInspectionsCompleted: 5, inspectionCompletionPct: 83 }],
  entitlements: [{ moduleKey: 'hse_core', state: 'enabled' }],
  activity: [{ id: 'a1', timestamp: '2026-12-15T09:38:00Z', actorName: 'Nour Samir', actorInitials: 'NS', actorRole: 'hse_reviewer', category: 'inspection', summaryEn: 'Inspection submitted', summaryAr: 'تم إرسال تفتيش', targetRoute: '/hse/inspections', recordCode: null }],
};

const hseOverview = {
  asOfDate: '2026-12-15',
  inspections: { total: 64, completed: 42, inProgress: 12, queued: 10, cohortCompleted: 42, cohortTotal: 54, cohortCompletionPct: 78, overallCompletionPct: 66, targetPct: 90, deltaFromTarget: -12 },
  findings: { total: 159, open: 38, underReview: 9, closed: 112, criticalOpen: 4 },
  actions: { total: 111, open: 7, inProgress: 16, closureRequested: 4, closed: 84, active: 27, overdue: 12, oldestOverdueDays: 9, closedPct: 76 },
  pipeline: { stages: [{ key: 'inspection', count: 64 }, { key: 'finding', count: 159 }, { key: 'action', count: 111 }, { key: 'closure_requested', count: 4 }, { key: 'verified_closed', count: 84 }] },
  interventionQueue: [{ type: 'action', code: 'ACT-101', title: 'Replace guard', siteId: S, priority: 'critical', dueDate: '2026-12-06', daysUntilDue: -9, route: '/hse/actions/act-101' }],
  charts: { raisedVsClosed: [{ weekStart: '2026-10-20', raised: 12, closed: 9 }], completionBySite: [{ siteId: S, name: 'Plant North', pct: 83, belowTarget: true }] },
};

describe('the anchor dashboards, the metric definitions and the CSV exports (CONTRACT §6)', () => {
  let h: Harness;
  beforeAll(async () => { h = await buildApp(); });
  afterAll(async () => { await h.close(); });
  beforeEach(() => { h.rpc.length = 0; h.sel.length = 0; h.setRows([]); h.setRpc(() => null); h.setAuthorize(true); });

  const auth = (r: request.Test) => r.set('Authorization', 'Bearer tok').set('X-Tenant-Id', T);

  it('company home answers SPEC S02 in one call, computed by the database', async () => {
    h.setRpc((fn) => (fn === 'hse_dashboard_company_home' ? companyHome : null));
    const res = await auth(request(h.app.getHttpServer()).get('/v1/dashboard/company-home'));
    expect(res.status).toBe(200);
    expect(res.body.readiness).toMatchObject({ completedCount: 3, totalCount: 7, percentage: 43 });
    expect(res.body.siteRollups[0]).toMatchObject({ code: 'NSM-PN', supervisorCoveragePct: 100 });
    // The activity item is bilingual and keyed; the English action text the database puts in actorName is not a person
    // and does not reach the wire (see docs/journey-display-copy.md).
    expect(res.body.activity[0]).toEqual({
      id: 'a1', timestamp: '2026-12-15T09:38:00Z', actorName: 'Nour Samir', actorInitials: 'NS', actorRole: 'hse_reviewer',
      category: 'inspection', summaryEn: 'Inspection submitted', summaryAr: 'تم إرسال تفتيش', targetRoute: '/hse/inspections',
    });
    expect(res.body.activity[0]).not.toHaveProperty('recordCode');
    expect(h.rpc.find((c) => c.fn === 'hse_dashboard_company_home')?.args).toEqual({ p_tenant: T });
  });

  it('the HSE overview carries the metrics, the pipeline and both charts, and needs view_hse_overview', async () => {
    h.setRpc((fn) => (fn === 'hse_dashboard_overview' ? hseOverview : null));
    const res = await auth(request(h.app.getHttpServer()).get(`/v1/dashboard/hse-overview?siteId=${S}`));
    expect(res.status).toBe(200);
    expect(res.body.inspections).toMatchObject({ cohortCompletionPct: 78, targetPct: 90 });
    expect(res.body.charts.completionBySite[0].belowTarget).toBe(true);
    // The queue item carries the date and the day count the database sends, plus the bucket; no formatted sentence.
    expect(res.body.interventionQueue[0]).toEqual({
      type: 'action', code: 'ACT-101', title: 'Replace guard', siteId: S, priority: 'critical',
      dueDate: '2026-12-06', daysUntilDue: -9, route: '/hse/actions/act-101', dueBucket: 'overdue',
    });
    expect(res.body.interventionQueue[0]).not.toHaveProperty('dueLabel');
    expect(h.rpc[0]).toMatchObject({ fn: 'route_authorize', args: { p_capability: 'hse.dashboard.read', p_action: 'read' } });
    expect(h.rpc.find((c) => c.fn === 'hse_dashboard_overview')?.args).toEqual({ p_tenant: T, p_site: S });

    h.setAuthorize(false);
    const denied = await auth(request(h.app.getHttpServer()).get('/v1/dashboard/hse-overview'));
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('capability_denied');
  });

  it('the metric definitions publish every denominator the UI must print', async () => {
    const res = await auth(request(h.app.getHttpServer()).get('/v1/reports/definitions'));
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(METRIC_DEFINITIONS.length);
    for (const item of res.body.items) {
      // Every phrase a person reads is bilingual: nothing is English-only prose.
      for (const key of ['labelEn', 'labelAr', 'numeratorEn', 'numeratorAr', 'denominatorEn', 'denominatorAr', 'roundingEn', 'roundingAr']) {
        expect(typeof item[key]).toBe('string');
      }
      for (const key of ['labelAr', 'numeratorAr', 'denominatorAr', 'roundingAr']) expect(item[key]).toMatch(/[\u0600-\u06FF]/);
      expect(item).not.toHaveProperty('numerator');
      expect(item).not.toHaveProperty('rounding');
      expect(item.metricKey).toMatch(/^[A-Za-z]+$/);
    }
  });

  it('every export answers as a file with the SPEC S22 columns in order', async () => {
    h.setRpc((fn) => (fn === 'report_rows'
      ? [
          { tenant_code: 'NSM-01', action_code: 'ACT-101', title: 'Replace guard', priority: 'critical', status: 'in_progress', site: 'Plant North', assignee: 'Omar Khaled', reviewer_name: 'Mariam Ali', source_finding: 'FND-201', source_inspection: 'INS-2026-101', due_date: '2026-12-22' },
        ]
      : null));
    for (const dataset of ['inspections', 'findings', 'actions'] as const) {
      const res = await auth(request(h.app.getHttpServer()).get(`/v1/reports/${dataset}.csv`));
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/csv');
      expect(res.headers['content-disposition']).toBe(`attachment; filename="sentriq-${dataset}.csv"`);
      expect(res.text.charCodeAt(0)).toBe(0xfeff);
      expect(res.text.split('\r\n')[0].replace('\ufeff', '')).toBe(REPORT_COLUMNS[dataset].map((c) => c.header).join(','));
      expect(h.rpc.filter((c) => c.fn === 'report_rows').pop()?.args).toEqual({ p_tenant: T, p_dataset: dataset, p_site: null });
    }
  });

  it('an export is ordered by its own date with the code only as a tiebreak, not by the code string', async () => {
    // The database orders by code; 1023 inspections means four-digit codes, and INS-2026-1000 sorts before INS-2026-999.
    h.setRpc((fn) => (fn === 'report_rows'
      ? [
          { tenant_code: 'NSM-01', inspection_code: 'INS-2026-1000', title: 'December walk', form_code: 'FRM-001', form_revision: 2, site: 'Plant North', inspector: 'Omar Khaled', status: 'completed', in_current_cohort: true, date: '2026-12-02' },
          { tenant_code: 'NSM-01', inspection_code: 'INS-2026-999', title: 'November walk', form_code: 'FRM-001', form_revision: 1, site: 'Plant North', inspector: 'Omar Khaled', status: 'completed', in_current_cohort: true, date: '2026-12-01' },
          { tenant_code: 'NSM-01', inspection_code: 'INS-2026-101', title: 'Same day, earlier code', form_code: 'FRM-001', form_revision: 1, site: 'Plant South', inspector: 'Nour Samir', status: 'completed', in_current_cohort: true, date: '2026-12-02' },
        ]
      : null));
    const res = await auth(request(h.app.getHttpServer()).get('/v1/reports/inspections.csv'));
    expect(res.status).toBe(200);
    const codes = res.text.trim().split('\r\n').slice(1).map((line) => line.split(',')[1]);
    // The date decides first (2026-12-01, then the two 2026-12-02 rows); the code is only the tiebreak inside one day,
    // where its lexical order is what the contract allows it to be.
    expect(codes).toEqual(['INS-2026-999', 'INS-2026-1000', 'INS-2026-101']);
  });

  it('an export row with no date goes last, never ahead of dated rows', async () => {
    h.setRpc((fn) => (fn === 'report_rows'
      ? [
          { tenant_code: 'NSM-01', action_code: 'ACT-101', title: 'No due date', priority: 'low', status: 'open', site: 'Plant North', assignee: 'Omar', reviewer_name: 'Mariam', source_finding: 'FND-201', source_inspection: 'INS-2026-101', due_date: null },
          { tenant_code: 'NSM-01', action_code: 'ACT-999', title: 'Due first', priority: 'high', status: 'open', site: 'Plant North', assignee: 'Omar', reviewer_name: 'Mariam', source_finding: 'FND-201', source_inspection: 'INS-2026-101', due_date: '2026-12-20' },
        ]
      : null));
    const res = await auth(request(h.app.getHttpServer()).get('/v1/reports/actions.csv'));
    const codes = res.text.trim().split('\r\n').slice(1).map((line) => line.split(',')[1]);
    expect(codes).toEqual(['ACT-999', 'ACT-101']);
  });

  it('an empty export is a header-only file, and a refusal is a JSON error with no file headers', async () => {
    h.setRpc((fn) => (fn === 'report_rows' ? [] : null));
    const empty = await auth(request(h.app.getHttpServer()).get('/v1/reports/findings.csv'));
    expect(empty.status).toBe(200);
    expect(empty.text.trim().split('\r\n')).toHaveLength(1);

    h.setRpc((fn) => { if (fn === 'report_rows') throw new PostgrestError(403, '42501', 'permission denied'); return null; });
    const refused = await auth(request(h.app.getHttpServer()).get('/v1/reports/findings.csv'));
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('capability_denied');
    expect(refused.headers['content-disposition']).toBeUndefined();
  });

  it('a dataset outside the three the contract names is refused', async () => {
    const res = await auth(request(h.app.getHttpServer()).get('/v1/reports/people.csv'));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(h.rpc.filter((c) => c.fn === 'report_rows')).toHaveLength(0);
  });

  it('the exports need export_reports', async () => {
    h.setAuthorize(false);
    const res = await auth(request(h.app.getHttpServer()).get('/v1/reports/actions.csv'));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('capability_denied');
    expect(h.rpc.find((c) => c.fn === 'route_authorize')?.args).toMatchObject({ p_capability: 'export', p_action: 'read' });
  });
});
