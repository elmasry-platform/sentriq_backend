import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from './app.module';
import { applyHardening } from './hardening';
import { enablePortalCors } from './cors';
import { asciiDigits, toAsciiInt } from './common/ascii-digits';

/**
 * Digits: Arabic-Indic and Persian digits in NUMBER and DATE fields are turned into ASCII at the edge, before validation. Free text is never rewritten. MOCKED network only (same harness idea
 * as full-pipeline.http.spec.ts): it proves what the Backend sends to the DB, not what the DB stores. Typed answers (a number or date inside an answer) are NOT normalised here: the DB owns them.
 * Also here: a reused clientOpId with a changed payload (decision 7). The Backend forwards both payloads unchanged and passes the DB's payload_mismatch answer through; whether the DB really
 * refuses it (ledger) is NOT proven by this mocked test.
 */
const T = '11111111-1111-4111-8111-111111111111', S = '22222222-2222-4222-8222-222222222222', V = '33333333-3333-4333-8333-333333333333', USER = '44444444-4444-4444-8444-444444444444';
let rest: (url: string, init?: RequestInit) => { status: number; body: unknown } = () => ({ status: 200, body: [] });
const calls: Array<{ url: string; init?: RequestInit }> = [];
const res = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body), text: () => Promise.resolve(body === undefined || body === null ? "" : JSON.stringify(body)) }) as unknown as Response;
const restCalls = () => calls.filter((c) => c.url.includes('/rest/v1/'));
/** The handler's own data calls: SupabaseAuthGuard's one `v_my_tenants` status read is a refusal gate, not a data call. */
const dataCalls = () => restCalls().filter((c) => !c.url.includes('/v_my_tenants'));
const lastBody = () => JSON.parse(String(restCalls().at(-1)?.init?.body ?? '{}'));

describe('asciiDigits (unit)', () => {
  it('maps both digit sets, leaves everything else alone', () => {
    expect(asciiDigits('٠١٢٣٤٥٦٧٨٩')).toBe('0123456789');
    expect(asciiDigits('۰۱۲۳۴۵۶۷۸۹')).toBe('0123456789');
    expect(asciiDigits('٢٠٢٧-٠١-١٥ abc فحص')).toBe('2027-01-15 abc فحص');
    expect(asciiDigits('12 abc')).toBe('12 abc');
  });
  it('toAsciiInt: digit strings become numbers; junk stays a string so validation refuses it', () => {
    expect(toAsciiInt('٢٠')).toBe(20); expect(toAsciiInt('۱۰')).toBe(10); expect(toAsciiInt(5)).toBe(5);
    expect(toAsciiInt('١٢٣abc')).toBe('١٢٣abc'); expect(toAsciiInt('')).toBe(''); expect(toAsciiInt('1.5')).toBe('1.5'); expect(toAsciiInt(null)).toBeNull();
  });
});

describe('digits at the edge (real AppModule, mocked network)', () => {
  let app: INestApplication;
  beforeAll(async () => {
    process.env.SUPABASE_URL = 'https://ref.supabase.co'; process.env.SUPABASE_ANON_KEY = 'anon-key-for-test'; process.env.AUTH_CACHE_TTL_SECONDS = '0';
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ bodyParser: false });
    applyHardening(app); enablePortalCors(app);
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });
  afterAll(async () => { await app.close(); });
  beforeEach(() => {
    calls.length = 0; rest = () => ({ status: 200, body: [] });
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url); calls.push({ url: u, init });
      if (u.includes('/auth/v1/user')) return res(200, { id: USER, email: 'u@example.com' });
      const r = rest(u, init); return res(r.status, r.body);
    });
  });
  afterEach(() => jest.restoreAllMocks());
  const bearer = { authorization: 'Bearer tok-a' };
  const post = (p: string, body: unknown) => request(app.getHttpServer()).post(p).set(bearer).send(body as object);
  const get = (p: string) => request(app.getHttpServer()).get(p).set(bearer);

  it('query limit and offset in Arabic-Indic and Persian digits reach PostgREST as ASCII', async () => {
    const r = await get(`/v1/forms?tenantId=${T}&limit=${encodeURIComponent('٢٠')}&offset=${encodeURIComponent('۱۰')}`);
    expect(r.status).toBe(200);
    const url = restCalls().at(-1)!.url;
    expect(url).toContain('limit=20'); expect(url).toContain('offset=10');
  });
  it('body expectedRevision as a digit string in Arabic digits becomes the number 3 in the DB call', async () => {
    rest = () => ({ status: 200, body: null });
    const r = await post(`/v1/forms/${S}/return`, { expectedRevision: '٣', reason: 'fix the flagged answers please' });
    expect(r.status).toBe(204); expect(lastBody().p_expected_revision).toBe(3);
  });
  it('path version in Arabic digits works (BoundedIntPipe)', async () => {
    const r = await get(`/v1/forms/${S}/versions/${encodeURIComponent('٣')}`);
    expect(r.status).toBe(200); expect(lastBody().p_version).toBe(3);
  });
  it('compare from/to in Arabic digits work too', async () => {
    const r = await get(`/v1/forms/${S}/compare?from=${encodeURIComponent('١')}&to=${encodeURIComponent('۲')}`);
    expect(r.status).toBe(200); expect(lastBody()).toMatchObject({ p_from: 1, p_to: 2 });
  });
  it('schedule create: dates and integers normalised, the title is NOT rewritten', async () => {
    rest = () => ({ status: 200, body: { scheduleId: S, revision: 1, version: 1, generated: 0 } });
    const title = 'فحص الحريق ١٢٣ site 4';
    const r = await post('/v1/schedules', { tenantId: T, siteId: T, templateId: T, title, frequency: 'daily', interval: '۲', startDate: '٢٠٢٧-٠١-١٥', endDate: '۲۰۲۷-۰۲-۱٥', timezone: 'Africa/Cairo', dueAfterDays: '١', inspectorMembershipId: T });
    expect(r.status).toBeLessThan(300);
    const b = lastBody();
    expect(b.p_start_date).toBe('2027-01-15'); expect(b.p_end_date).toBe('2027-02-15'); expect(b.p_interval).toBe(2); expect(b.p_due_after_days).toBe(1);
    expect(b.p_title).toBe(title);
  });
  it('still refused with 400 and no DB call: junk after digits, an impossible date, a negative number, a decimal', async () => {
    const base = { tenantId: T, siteId: T, templateId: T, title: 't', frequency: 'daily', timezone: 'Africa/Cairo', inspectorMembershipId: T };
    for (const bad of [
      { ...base, startDate: '٢٠٢٧-٠٢-٣١', dueAfterDays: 1 },
      { ...base, startDate: '2027-01-15', dueAfterDays: '١٢٣abc' },
      { ...base, startDate: '2027-01-15', dueAfterDays: '-١' },
      { ...base, startDate: '2027-01-15', dueAfterDays: '١.٥' },
    ]) { const r = await post('/v1/schedules', bad); expect(r.status).toBe(400); }
    expect((await get(`/v1/forms?tenantId=${T}&limit=${encodeURIComponent('٢٠x')}`)).status).toBe(400);
    expect(dataCalls()).toHaveLength(0);
  });
  it('decision 7: a reused clientOpId with a changed payload is forwarded unchanged and the DB payload_mismatch answer is passed through (mocked ledger answer)', async () => {
    const mk = (title: string) => ({ tenantId: T, ops: [{ clientOpId: V, op: 'start', inspectionId: S, templateId: T, siteId: T, title, payload: {} }] });
    rest = () => ({ status: 200, body: { results: [{ clientOpId: V, status: 'applied', revision: 1 }] } });
    const first = await post('/v1/inspections/sync', mk('First title'));
    expect(first.status).toBe(200);
    rest = () => ({ status: 200, body: { results: [{ clientOpId: V, status: 'rejected', reason: 'payload_mismatch' }] } });
    const second = await post('/v1/inspections/sync', mk('Changed title'));
    expect(second.status).toBe(200);
    expect(second.body.results).toEqual([{ clientOpId: V, status: 'rejected', reason: 'payload_mismatch' }]);   // not blocking:true (that flag is for validation_failed only)
    const sent = restCalls().map((c) => JSON.parse(String(c.init?.body)));
    expect(JSON.stringify(sent[0])).toContain('First title'); expect(JSON.stringify(sent[1])).toContain('Changed title');
    expect(JSON.stringify(sent[1])).toContain(V);
  });
});
