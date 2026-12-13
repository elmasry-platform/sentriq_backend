import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { applyHardening } from '../hardening';
import { PostgrestError, PostgrestService } from '../supabase/postgrest.service';
import { DashboardService } from './dashboard.service';
import { ReportsService } from './reports.service';

const T = '33333333-3333-4333-8333-333333333333';
const S = '77777777-7777-4777-8777-777777777777';
const U = '11111111-1111-4111-8111-111111111111';

const summary = {
  inspectionsTotal: 18,
  inspectionsByStatus: { submitted: 12, in_review: 4, approved: 2 },
  findingsTotal: 13,
  findingsBySite: [{ siteId: S, site: 'أكتوبر', count: 9 }],
  findingsByPriority: { high: 4, medium: 6, low: 3 },
  actionsTotal: 4,
  actionsByStatus: { open: 2, in_progress: 1, closed: 1 },
  actionsOverdue: 1,
  recentInspections: [{ id: 'i1', title: 'Monthly walkthrough', status: 'submitted', site: 'أكتوبر', submittedAt: '2026-12-06T20:00:00Z', inspectorName: 'منى' }],
};

const findingDbRow = {
  id: 'f1', site: 'أكتوبر', title: 'Fire extinguisher, expired', answer: 'He said "replace it"', priority: 'high',
  status: 'open', raised_at: '2026-12-06T20:00:00Z', inspection_title: 'Monthly walkthrough',
};

const actionDbRow = {
  id: 'a1', site: 'أكتوبر', title: 'Replace extinguisher', owner_name: 'منى', priority: 'high', status: 'open',
  due_at: '2026-12-01T00:00:00Z', overdue: true, opened_at: '2026-12-06T20:00:00Z', last_moved_at: '2026-12-06T21:00:00Z',
};

describe('DashboardService', () => {
  it('takes every number from api.dashboard_summary for this caller, and computes none of them', async () => {
    let seen: { fn: string; args: Record<string, unknown> } | null = null;
    const pg = { rpcSingle: async (fn: string, args: Record<string, unknown>) => { seen = { fn, args }; return summary; } } as unknown as PostgrestService;
    const out = await new DashboardService(pg).summary('tok', T);
    expect(seen!.fn).toBe('dashboard_summary');
    expect(seen!.args).toEqual({ p_tenant_id: T });
    expect(out).toEqual(summary);
  });

  it('answers zeros rather than undefined when the database returns nothing usable', async () => {
    const pg = { rpcSingle: async () => ({}) } as unknown as PostgrestService;
    const out = await new DashboardService(pg).summary('tok', T);
    expect(out).toMatchObject({ inspectionsTotal: 0, findingsTotal: 0, actionsTotal: 0, actionsOverdue: 0 });
    expect(out.findingsBySite).toEqual([]);
    expect(out.recentInspections).toEqual([]);
  });

  it('a refused read is a 403, never an empty dashboard that reads like a real zero', async () => {
    const pg = { rpcSingle: async () => { throw new PostgrestError(403, '42501', 'permission denied for function dashboard_summary'); } } as unknown as PostgrestService;
    await expect(new DashboardService(pg).summary('tok', T)).rejects.toMatchObject({ status: 403 });
  });
});

describe('ReportsService', () => {
  it('passes the site and the date range to the database and keeps the database order', async () => {
    const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    const pg = { rpcSingle: async (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); return [findingDbRow]; } } as unknown as PostgrestService;
    const out = await new ReportsService(pg).findings('tok', { tenantId: T, siteId: S, from: '2026-11-01T00:00:00Z', to: '2026-12-01T00:00:00Z' });
    expect(calls[0]).toEqual({ fn: 'report_findings', args: { p_tenant_id: T, p_site_id: S, p_from: '2026-11-01T00:00:00Z', p_to: '2026-12-01T00:00:00Z' } });
    expect(out).toEqual([{
      id: 'f1', site: 'أكتوبر', title: 'Fire extinguisher, expired', answer: 'He said "replace it"', priority: 'high',
      status: 'open', raisedAt: '2026-12-06T20:00:00Z', inspectionTitle: 'Monthly walkthrough',
    }]);
  });

  it('sends nulls for the filters the page left empty, so the database keeps every row', async () => {
    let args: Record<string, unknown> | null = null;
    const pg = { rpcSingle: async (_fn: string, a: Record<string, unknown>) => { args = a; return [actionDbRow]; } } as unknown as PostgrestService;
    await new ReportsService(pg).actions('tok', { tenantId: T });
    expect(args).toEqual({ p_tenant_id: T, p_site_id: null, p_from: null, p_to: null });
  });

  it('writes the findings CSV from the same rows the JSON returns, quoting what needs it', async () => {
    const pg = { rpcSingle: async () => [findingDbRow] } as unknown as PostgrestService;
    const csv = await new ReportsService(pg).findingsCsv('tok', { tenantId: T });
    const lines = csv.split('\r\n');
    expect(csv.startsWith('\ufeff')).toBe(true);
    expect(lines[0]).toBe('\ufeffRaised,Site,Inspection,Finding,Answer,Priority,Status,Finding ID');
    expect(lines[1]).toBe('2026-12-06T20:00:00Z,أكتوبر,Monthly walkthrough,"Fire extinguisher, expired","He said ""replace it""",high,open,f1');
  });

  it('neutralises a cell a spreadsheet would run as a formula, and leaves numbers alone', async () => {
    const rows = [
      { ...findingDbRow, id: 'f2', title: '=HYPERLINK("http://evil.example","click")', answer: '+1+1' },
      { ...findingDbRow, id: 'f3', title: '@user mentioned this', answer: '-5' },
      { ...findingDbRow, id: 'f4', title: '-cmd|calc', answer: '\tTAB' },
    ];
    const pg = { rpcSingle: async () => rows } as unknown as PostgrestService;
    const csv = await new ReportsService(pg).findingsCsv('tok', { tenantId: T });
    const lines = csv.split('\r\n');
    // =HYPERLINK(...) contains a comma and quotes, so it is quoted as well as prefixed.
    expect(lines[1]).toContain(`"'=HYPERLINK(""http://evil.example"",""click"")"`);
    expect(lines[1]).toContain(`,'+1+1,`);
    expect(lines[2]).toContain(`'@user mentioned this`);
    // This build prefixes a leading minus too, so a negative number reads as text rather than a formula.
    expect(lines[2]).toContain(`,'-5,`);
    expect(lines[3]).toContain(`'-cmd|calc`);
    expect(lines[3]).toContain(`'\tTAB`);
  });

  it('writes the actions CSV with the overdue flag as a word a reader understands', async () => {
    const pg = { rpcSingle: async () => [actionDbRow] } as unknown as PostgrestService;
    const csv = await new ReportsService(pg).actionsCsv('tok', { tenantId: T });
    expect(csv.split('\r\n')[1]).toBe('2026-12-06T20:00:00Z,أكتوبر,Replace extinguisher,منى,high,open,2026-12-01T00:00:00Z,yes,2026-12-06T21:00:00Z,a1');
  });
});

describe('dashboard and reports over HTTP (DB mocked)', () => {
  const USER = { id: U, email: 'u@example.com' };
  let app: INestApplication;
  let seen: Array<{ url: string; method: string; headers: Record<string, string>; body?: string }>;
  const authResponse = { ok: true, status: 200, json: () => Promise.resolve(USER) } as unknown as Response;
  const json = (body: unknown, status = 200) => ({ ok: status < 400, status, text: () => Promise.resolve(JSON.stringify(body)), json: () => Promise.resolve(body) }) as unknown as Response;

  beforeAll(async () => {
    process.env.SUPABASE_URL = 'https://ref.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    applyHardening(app);
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });
  afterAll(async () => { await app.close(); });

  beforeEach(() => {
    seen = [];
    jest.spyOn(globalThis, 'fetch').mockImplementation((url: unknown, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
      const u = String(url);
      if (u.includes('/auth/v1/user')) return Promise.resolve(authResponse);
      seen.push({ url: u, method: init?.method ?? 'GET', headers: (init?.headers ?? {}) as Record<string, string>, body: init?.body });
      if (u.includes('/rest/v1/rpc/dashboard_summary')) return Promise.resolve(json(summary));
      if (u.includes('/rest/v1/rpc/report_findings')) return Promise.resolve(json([findingDbRow]));
      if (u.includes('/rest/v1/rpc/report_actions')) return Promise.resolve(json([actionDbRow]));
      if (u.includes('/rest/v1/rpc/')) return Promise.resolve(json({ message: 'permission denied', code: '42501' }, 403));
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ message: 'unexpected call' }), text: () => Promise.resolve('{}') } as unknown as Response);
    });
  });
  afterEach(() => jest.restoreAllMocks());

  it('GET /v1/dashboard asks the database for the counts with the caller token', async () => {
    const res = await request(app.getHttpServer()).get(`/v1/dashboard?tenantId=${T}`).set('Authorization', 'Bearer tok');
    expect(res.status).toBe(200);
    expect(res.body).toEqual(summary);
    expect(seen[0].url).toBe('https://ref.supabase.co/rest/v1/rpc/dashboard_summary');
    expect(JSON.parse(seen[0].body!)).toEqual({ p_tenant_id: T });
    expect(seen[0].headers.authorization).toBe('Bearer tok');
    expect(seen[0].headers['Accept-Profile']).toBe('api');
  });

  it('refuses a malformed tenant before any database call', async () => {
    const res = await request(app.getHttpServer()).get('/v1/dashboard?tenantId=nope').set('Authorization', 'Bearer tok');
    expect(res.status).toBe(400);
    expect(seen).toHaveLength(0);
  });

  it('GET /v1/reports/findings carries the filters through and refuses a malformed date', async () => {
    const ok = await request(app.getHttpServer())
      .get(`/v1/reports/findings?tenantId=${T}&siteId=${S}&from=2026-11-01T00:00:00Z&to=2026-12-01T00:00:00Z`)
      .set('Authorization', 'Bearer tok');
    expect(ok.status).toBe(200);
    expect(ok.body[0]).toMatchObject({ id: 'f1', raisedAt: '2026-12-06T20:00:00Z' });
    expect(JSON.parse(seen[0].body!)).toEqual({ p_tenant_id: T, p_site_id: S, p_from: '2026-11-01T00:00:00Z', p_to: '2026-12-01T00:00:00Z' });

    seen = [];
    const bad = await request(app.getHttpServer()).get(`/v1/reports/findings?tenantId=${T}&from=lastweek`).set('Authorization', 'Bearer tok');
    expect(bad.status).toBe(400);
    expect(seen).toHaveLength(0);
  });

  it('the CSV download answers as a file, not as JSON', async () => {
    const res = await request(app.getHttpServer()).get(`/v1/reports/actions.csv?tenantId=${T}`).set('Authorization', 'Bearer tok');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toContain('attachment');
    expect(res.text).toContain('Opened,Site,Action,Owner,Priority,Status,Due,Overdue,Last moved,Action ID');
    expect(res.text).toContain('Replace extinguisher');
  });

  it('a caller the database refuses gets a 403 on the report, not an empty file', async () => {
    jest.spyOn(globalThis, 'fetch').mockImplementation((url: unknown) => {
      if (String(url).includes('/auth/v1/user')) return Promise.resolve(authResponse);
      return Promise.resolve(json({ message: 'permission denied', code: '42501' }, 403));
    });
    const res = await request(app.getHttpServer()).get(`/v1/reports/findings.csv?tenantId=${T}`).set('Authorization', 'Bearer tok');
    expect(res.status).toBe(403);
    expect(res.headers['content-disposition']).toBeUndefined();
  });

  it('neutralizes CSV formula injection cells across =, +, -, @, tab, and space-prefixed formulas (F-BE-08)', async () => {
    const evilRows = [
      { ...findingDbRow, id: 'f-eq', title: '=CMD("calc")', answer: '+1+1', site: '-2+3', inspection_title: '@SUM(A1)' },
      { ...findingDbRow, id: 'f-ws', title: '\t=1+1', answer: ' =2+2', site: ' \r\n+3', inspection_title: 'Normal title' },
    ];
    const pg = { rpcSingle: async () => evilRows } as unknown as PostgrestService;
    const csv = await new ReportsService(pg).findingsCsv('tok', { tenantId: T });
    expect(csv).toContain("'-2+3");
    expect(csv).toContain("'@SUM(A1)");
    expect(csv).toContain("'=CMD(\"\"calc\"\")");
    expect(csv).toContain("'+1+1");
    expect(csv).toContain("'\t=1+1");
    expect(csv).toContain("' =2+2");
    expect(csv).toContain('Normal title');
  });

  it('rethrows non-PostgrestError failures cleanly instead of masking bugs as 502 (F-BE-09)', async () => {
    const bugPg = {
      rpcSingle: async () => {
        throw new TypeError('internal_serialization_bug');
      },
    } as unknown as PostgrestService;
    await expect(new DashboardService(bugPg).summary('tok', T)).rejects.toBeInstanceOf(TypeError);
    await expect(new ReportsService(bugPg).findings('tok', { tenantId: T })).rejects.toBeInstanceOf(TypeError);
  });
});
