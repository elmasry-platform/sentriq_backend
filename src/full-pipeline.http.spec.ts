import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from './app.module';
import { applyHardening } from './hardening';
import { enablePortalCors } from './cors';

/**
 * FULL PIPELINE, MOCKED SUPABASE. The app is built the way main.ts builds it: real AppModule (real auth guard, identity service, throttler, PostgREST client, every controller and service),
 * bodyParser off + applyHardening (body limits, helmet, no-store, BusyFilter), CORS, and the strict global ValidationPipe. ONLY the network is replaced: global fetch answers the Supabase
 * auth endpoint and PostgREST with the JSON shape PostgREST uses ({code, message, details, hint}). Nothing touches a database. It does NOT prove what the real DB or PostgREST answers.
 * ALSO NOT PROVEN: (a) the DE functions 060-071 are NOT on TEST, so every DB answer here is assumed from DE's files; (b) the 413 sizes use the Backend's own byte count (Express parser and SYNC_MAX_BYTES), not Vercel's request-body limit (4.5 MB by default, see docs "Limits"), which is never reached first.
 */
const T = '11111111-1111-4111-8111-111111111111', S = '22222222-2222-4222-8222-222222222222', V = '33333333-3333-4333-8333-333333333333', USER = '44444444-4444-4444-8444-444444444444';
const ANON = 'anon-key-for-test';
type Rest = (url: string, init?: RequestInit) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>;
let rest: Rest = () => ({ status: 200, body: [] });
let auth: (token: string) => { status: number; body?: unknown } | 'throw' = () => ({ status: 200, body: { id: USER, email: 'u@example.com' } });
const calls: Array<{ url: string; init?: RequestInit }> = [];
const res = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) }) as unknown as Response;

async function build(): Promise<INestApplication> {
  process.env.SUPABASE_URL = 'https://ref.supabase.co'; process.env.SUPABASE_ANON_KEY = ANON; process.env.AUTH_CACHE_TTL_SECONDS = '0';
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = mod.createNestApplication({ bodyParser: false });
  applyHardening(app); enablePortalCors(app);
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.init();
  return app;
}
beforeEach(() => {
  calls.length = 0; rest = () => ({ status: 200, body: [] }); auth = () => ({ status: 200, body: { id: USER, email: 'u@example.com' } });
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url); calls.push({ url: u, init });
    if (u.includes('/auth/v1/user')) {
      const tok = String((init?.headers as Record<string, string>).authorization).replace('Bearer ', '');
      const a = auth(tok); if (a === 'throw') throw new Error('network down'); return res(a.status, a.body);
    }
    const r = await rest(u, init); return res(r.status, r.body);
  });
});
afterEach(() => jest.restoreAllMocks());
const restCalls = () => calls.filter((c) => c.url.includes('/rest/v1/'));
const pgErr = (code: string, message: string, status = 400, hint: string | null = null) => ({ status, body: { code, message, details: null, hint } });

describe('full pipeline (real AppModule, mocked network)', () => {
  let app: INestApplication;
  beforeAll(async () => { app = await build(); });
  afterAll(async () => { await app.close(); });
  const bearer = (tok = 'tok-a') => ({ authorization: `Bearer ${tok}` });
  const post = (p: string, body: unknown, tok = 'tok-a') => request(app.getHttpServer()).post(p).set(bearer(tok)).send(body as object);
  const get = (p: string, tok = 'tok-a') => request(app.getHttpServer()).get(p).set(bearer(tok));
  const op = (payload: unknown) => ({ clientOpId: V, op: 'start', inspectionId: S, templateId: T, siteId: T, title: 'Daily', payload });

  describe('401 and identity (the body is NOT {code}: key on the HTTP status)', () => {
    it('no token: 401 bearer_token_required, no auth or DB call', async () => {
      const r = await request(app.getHttpServer()).get(`/v1/forms?tenantId=${T}`);
      expect(r.status).toBe(401); expect(r.body.message).toBe('bearer_token_required'); expect(r.body.code).toBeUndefined();
      expect(calls).toHaveLength(0);
    });
    it('a wrong scheme or an empty bearer is 401', async () => {
      for (const h of ['Basic abc', 'Bearer', 'Bearer ', 'abc']) expect((await request(app.getHttpServer()).get(`/v1/forms?tenantId=${T}`).set('authorization', h)).status).toBe(401);
    });
    it('the auth server says 401 or 403: 401 invalid_or_expired_token, no DB call', async () => {
      for (const st of [401, 403]) { calls.length = 0; auth = () => ({ status: st, body: {} }); const r = await get(`/v1/forms?tenantId=${T}`, `t${st}`); expect(r.status).toBe(401); expect(r.body.message).toBe('invalid_or_expired_token'); expect(restCalls()).toHaveLength(0); }
    });
    it('the auth server answers without a user id: 401 invalid_token_payload', async () => {
      auth = () => ({ status: 200, body: {} }); const r = await get(`/v1/forms?tenantId=${T}`, 't-nopayload');
      expect(r.status).toBe(401); expect(r.body.message).toBe('invalid_token_payload');
    });
    it('the auth server errors (500) or is unreachable: 503 identity_provider_error / identity_provider_unreachable', async () => {
      auth = () => ({ status: 500, body: {} }); let r = await get(`/v1/forms?tenantId=${T}`, 't-500');
      expect(r.status).toBe(503); expect(r.body.message).toBe('identity_provider_error');
      auth = () => 'throw'; r = await get(`/v1/forms?tenantId=${T}`, 't-down');
      expect(r.status).toBe(503); expect(r.body.message).toBe('identity_provider_unreachable');
    });
    it('every route except /health is 401 without a token (whole real route table)', async () => {
      for (const [m, p] of [['get', '/v1/forms'], ['post', '/v1/forms'], ['get', '/v1/inspections'], ['get', '/v1/inspections/review-queue'], ['post', '/v1/inspections/sync'], ['post', `/v1/inspections/${T}/review`], ['post', '/v1/evidence/intents'], ['get', '/v1/schedules'], ['post', '/v1/schedules'], ['get', '/v1/occurrences'], ['get', '/v1/me/capabilities'], ['post', '/v1/authorize']] as const) {
        const r = await request(app.getHttpServer())[m](p); expect({ p, s: r.status }).toEqual({ p, s: 401 });
      }
      expect((await request(app.getHttpServer()).get('/health')).status).toBe(200);
    });
  });

  describe('the caller token is the only credential forwarded', () => {
    it('PostgREST gets the caller bearer, the ANON key as apikey, the api profile, and never anything else', async () => {
      await get(`/v1/inspections?tenantId=${T}&mine=true`, 'tok-forward');
      const c = restCalls()[0]; const h = c.init?.headers as Record<string, string>;
      expect(c.url.startsWith('https://ref.supabase.co/rest/v1/v_inspections?')).toBe(true);
      expect(h.authorization).toBe('Bearer tok-forward'); expect(h.apikey).toBe(ANON); expect(h['Accept-Profile']).toBe('api');
      expect(new URL(c.url).searchParams.get('inspectorId')).toBe(`eq.${USER}`); // user id from the verified token, not from the request
    });
    it('an RPC goes to /rest/v1/rpc/<fn> with the caller bearer and the Content-Profile api', async () => {
      rest = () => ({ status: 200, body: { results: [{ clientOpId: V, status: 'applied' }] } });
      const r = await post('/v1/inspections/sync', { tenantId: T, ops: [op({})] }, 'tok-rpc');
      expect(r.status).toBe(200); expect(r.body.results[0].status).toBe('applied');
      const c = restCalls()[0]; const h = c.init?.headers as Record<string, string>;
      expect(c.url).toBe('https://ref.supabase.co/rest/v1/rpc/inspection_sync'); expect(h.authorization).toBe('Bearer tok-rpc'); expect(h['Content-Profile']).toBe('api');
    });
  });

  describe('body limits (parsed BEFORE auth, so an oversized body is refused without a token)', () => {
    it('sync: a 300 KB body passes the parser and reaches the DB', async () => {
      rest = () => ({ status: 200, body: { results: [{ clientOpId: V, status: 'applied' }] } });
      const r = await post('/v1/inspections/sync', { tenantId: T, ops: [op({ blob: 'x'.repeat(300_000) })] });
      expect(r.status).toBe(200); expect(restCalls()).toHaveLength(1);
    });
    it('sync: between 900,000 bytes and 1 MB is 413 payload_too_large from the Backend, and the DB is NOT called', async () => {
      const r = await post('/v1/inspections/sync', { tenantId: T, ops: [op({ blob: 'x'.repeat(950_000) })] });
      expect(r.status).toBe(413); expect(r.body).toMatchObject({ code: 'payload_too_large' }); expect(restCalls()).toHaveLength(0);
    });
    it('sync: over 1 MB is refused by the parser with 413, no auth call, no DB call', async () => {
      const r = await request(app.getHttpServer()).post('/v1/inspections/sync').set('content-type', 'application/json').send(JSON.stringify({ tenantId: T, ops: [op({ blob: 'x'.repeat(1_200_000) })] }));
      expect(r.status).toBe(413); expect(calls).toHaveLength(0);
    });
    it('every other route: over 100 KB is 413 from the parser', async () => {
      for (const p of ['/v1/forms/validate', '/v1/forms', '/v1/schedules', '/v1/authorize']) {
        const r = await request(app.getHttpServer()).post(p).set(bearer()).set('content-type', 'application/json').send(JSON.stringify({ blob: 'x'.repeat(150_000) }));
        expect({ p, s: r.status }).toEqual({ p, s: 413 });
      }
      expect(calls).toHaveLength(0);
    });
    it('a 413 from the parser does not echo a stack trace or file paths', async () => {
      const r = await request(app.getHttpServer()).post('/v1/forms').set('content-type', 'application/json').send(JSON.stringify({ blob: 'x'.repeat(150_000) }));
      expect(r.text).not.toMatch(/node_modules|\.ts:\d+|at \w+ \(/);
    });
    it('a malformed JSON body is 400, not 500', async () => {
      const r = await request(app.getHttpServer()).post('/v1/forms/validate').set(bearer()).set('content-type', 'application/json').send('{"a":');
      expect(r.status).toBe(400);
    });
  });

  describe('strict validation: unknown query params, unknown body fields, bad ids are 400 and never reach the DB', () => {
    it.each([
      `/v1/forms?tenantId=${T}&x=1`, `/v1/inspections?tenantId=${T}&workspaceId=${S}`, `/v1/inspections/review-queue?tenantId=${T}&userId=${S}`,
      `/v1/schedules?tenantId=${T}&limit=201`, `/v1/occurrences?tenantId=${T}&overdue=maybe`, `/v1/forms/${T}/compare?from=0&to=1`, `/v1/forms/not-a-uuid`, `/v1/inspections/not-a-uuid`,
    ])('GET %s is 400', async (p) => {
      const r = await get(p); expect(r.status).toBe(400); expect(restCalls()).toHaveLength(0);
    });
    it('unknown body fields are 400 (inspector/user/actor ids cannot be smuggled in), and the 400 body names the field only', async () => {
      const r = await post('/v1/inspections/sync', { tenantId: T, ops: [{ ...op({}), inspectorMembershipId: V }] });
      expect(r.status).toBe(400); expect(restCalls()).toHaveLength(0);
      expect(JSON.stringify(r.body)).not.toContain('tok-a');
      expect((await post(`/v1/inspections/${T}/review`, { expectedRevision: 1, decision: 'approve', reviewerId: V })).status).toBe(400);
      expect((await post(`/v1/schedules/${T}/reassign`, { expectedRevision: 1, membershipId: V, userId: V })).status).toBe(400);
    });
    it('an unknown route is 404 and a wrong method is 404, both with no-store', async () => {
      const a = await get('/v1/nope'); expect(a.status).toBe(404); expect(a.headers['cache-control']).toBe('no-store');
      expect((await request(app.getHttpServer()).delete(`/v1/forms/${T}`).set(bearer())).status).toBe(404);
    });
  });

  describe('PostgREST error JSON to HTTP (status, body code, no DB text leaked)', () => {
    const sched = { tenantId: T, siteId: T, templateId: T, title: 't', frequency: 'daily', startDate: '2026-12-01', timezone: 'Africa/Cairo', dueAfterDays: 1, inspectorMembershipId: V, reviewerMembershipId: V };
    const intent = { tenantId: T, clientEvidenceId: V, inspectionId: S, questionId: 'q1', fileName: 'a.jpg', mimeType: 'image/jpeg', bytes: 1000, sha256: 'a'.repeat(64) };
    // evidence_target_missing and inspection_not_found are faked as DE raises them (22023, HTTP 400 from PostgREST); the Backend chooses 404.
    const CASES: Array<[string, string, () => Promise<request.Response>, { status: number; body: unknown }, number, string]> = [
      ['422 reviewer_same_as_inspector', 'schedule create', () => post('/v1/schedules', sched), pgErr('22023', 'reviewer_same_as_inspector'), 422, 'reviewer_same_as_inspector'],
      ['404 evidence_target_missing', 'evidence intent', () => post('/v1/evidence/intents', intent), pgErr('22023', 'evidence_target_missing'), 404, 'evidence_target_missing'],
      ['403 insufficient_privilege (42501)', 'evidence intent', () => post('/v1/evidence/intents', intent), pgErr('42501', 'insufficient_privilege', 403), 403, 'forbidden'],
      ['403 PostgREST 401/403 with no code', 'review', () => post(`/v1/inspections/${T}/review`, { expectedRevision: 1, decision: 'approve' }), { status: 403, body: { message: 'permission denied' } }, 403, 'forbidden'],
      ['413 payload_too_large from the DB', 'sync', () => post('/v1/inspections/sync', { tenantId: T, ops: [op({})] }), pgErr('22023', 'payload_too_large'), 413, 'payload_too_large'],
      ['409 P0409 (custom SQLSTATE arrives as HTTP 400)', 'review', () => post(`/v1/inspections/${T}/review`, { expectedRevision: 1, decision: 'approve' }), pgErr('P0409', 'inspection_revision_conflict'), 409, 'inspection_revision_conflict'],
      ['409 schedule_revision_conflict', 'schedule cancel', () => post(`/v1/schedules/${T}/cancel`, { expectedRevision: 1, reason: 'site closed' }), pgErr('P0409', 'schedule_revision_conflict'), 409, 'schedule_revision_conflict'],
      ['409 40001 on sync (DEFENSIVE: no DE migration in the final stack raises 40001 "inspection review is stale"; kept in case a DB path does)', 'sync', () => post('/v1/inspections/sync', { tenantId: T, ops: [op({})] }), pgErr('40001', 'inspection review is stale', 409), 409, 'inspection_revision_conflict'],
      ['422 evidence_inspection_full', 'evidence confirm', () => post(`/v1/evidence/${T}/confirm`, { sha256: 'a'.repeat(64) }), pgErr('22023', 'evidence_inspection_full'), 422, 'evidence_inspection_full'],
      ['413 evidence_photo_too_large', 'evidence intent', () => post('/v1/evidence/intents', intent), pgErr('22023', 'evidence_photo_too_large'), 413, 'evidence_photo_too_large'],
      ['404 inspection_not_found on reassign', 'reassign', () => post(`/v1/inspections/${T}/reassign`, { expectedRevision: 1, membershipId: V }), pgErr('22023', 'inspection_not_found'), 404, 'inspection_not_found'],
      ['423 form_locked_in_approval', 'form approve', () => post(`/v1/forms/${T}/approve`, { expectedRevision: 1 }), pgErr('23514', 'form_locked_in_approval'), 423, 'form_locked_in_approval'],
    ];
    it.each(CASES)('%s (%s)', async (_n, _r, run, pg, status, code) => {
      rest = () => pg; const r = await run();
      expect(r.status).toBe(status); expect(r.body).toMatchObject({ code }); expect(restCalls()).toHaveLength(1);
      expect(r.headers['cache-control']).toBe('no-store');
    });
    it('form_approver_must_differ_from_author: 403 and the DB hint travels as message', async () => {
      rest = () => pgErr('42501', 'form_approver_must_differ_from_author', 403, 'Ask another approver.');
      const r = await post(`/v1/forms/${T}/approve`, { expectedRevision: 1 });
      expect(r.status).toBe(403); expect(r.body).toMatchObject({ code: 'form_approver_must_differ_from_author', message: 'Ask another approver.' });
    });
    it('lock timeout 55P03: retried once (2 DB calls), then 503 busy_retry with Retry-After: 1', async () => {
      rest = () => pgErr('55P03', 'canceling statement due to lock timeout');
      const r = await post(`/v1/inspections/${T}/review`, { expectedRevision: 1, decision: 'approve' });
      expect(r.status).toBe(503); expect(r.body).toMatchObject({ code: 'busy_retry' }); expect(r.headers['retry-after']).toBe('1'); expect(restCalls()).toHaveLength(2);
    });
    it('lock timeout on a FORM route with the real DE name form_locked_try_again (55P03; lock_timeout is only set in the form RPCs): retried once, then 503 busy_retry', async () => {
      rest = () => pgErr('55P03', 'form_locked_try_again');
      const r = await post(`/v1/forms/${T}/approve`, { expectedRevision: 1 });
      expect(r.status).toBe(503); expect(r.body).toMatchObject({ code: 'busy_retry' }); expect(r.headers['retry-after']).toBe('1'); expect(restCalls()).toHaveLength(2);
    });
    it('P0409 and 40001 are NEVER retried (exactly one DB call)', async () => {
      for (const code of ['P0409', '40001']) { calls.length = 0; rest = () => pgErr(code, 'inspection_revision_conflict', 409); await post(`/v1/inspections/${T}/review`, { expectedRevision: 1, decision: 'approve' }); expect(restCalls()).toHaveLength(1); }
    });
    it('an unknown DB name, a PostgREST schema error and a non-JSON failure are 502 database_error and leak no DB text', async () => {
      for (const pg of [pgErr('XX000', 'secret_table_name_leak'), pgErr('PGRST106', 'Invalid schema: api'), pgErr('42P01', 'relation "hse.secret" does not exist', 404)]) {
        rest = () => pg; const r = await post(`/v1/inspections/${T}/review`, { expectedRevision: 1, decision: 'approve' });
        expect(r.status).toBe(502); expect(r.body.message).toBe('database_error');
        expect(r.text).not.toMatch(/secret|PGRST|XX000|42P01|hse\./);
      }
    });
    it('a read that fails gets the same mapping (list 403 and 502)', async () => {
      rest = () => ({ status: 401, body: { code: 'PGRST301', message: 'JWT expired' } });
      expect((await get(`/v1/inspections?tenantId=${T}`)).status).toBe(403);
      rest = () => ({ status: 500, body: { message: 'boom' } });
      const r = await get(`/v1/schedules?tenantId=${T}`); expect(r.status).toBe(502); expect(r.text).not.toContain('boom');
    });
    it('reopen is 501 reopen_not_available and makes NO DB call', async () => {
      const r = await post(`/v1/inspections/${T}/reopen`, { expectedRevision: 1, reason: 'needs another look' });
      expect(r.status).toBe(501); expect(r.body).toMatchObject({ code: 'reopen_not_available' }); expect(restCalls()).toHaveLength(0);
    });
  });

  describe('headers and CORS', () => {
    it('success, 400, 401 and 502 all carry Cache-Control: no-store, helmet headers, and no x-powered-by', async () => {
      rest = () => pgErr('XX000', 'x');
      const rs = [await get(`/v1/forms?tenantId=${T}`), await get('/v1/forms?tenantId=bad'), await request(app.getHttpServer()).get('/v1/forms'), await request(app.getHttpServer()).get('/health')];
      for (const r of rs) { expect(r.headers['cache-control']).toBe('no-store'); expect(r.headers['x-powered-by']).toBeUndefined(); expect(r.headers['x-content-type-options']).toBe('nosniff'); }
      expect(rs.map((r) => r.status)).toEqual([502, 400, 401, 200]);
    });
    it('preflight: the portal origin may use PUT with authorization; an unknown origin gets no allow-origin header', async () => {
      const ok = await request(app.getHttpServer()).options('/v1/forms').set('Origin', 'https://app.sentriq-landing.pages.dev').set('Access-Control-Request-Method', 'PUT').set('Access-Control-Request-Headers', 'authorization,content-type');
      expect(ok.headers['access-control-allow-origin']).toBe('https://app.sentriq-landing.pages.dev'); expect(ok.headers['access-control-allow-methods']).toContain('PUT');
      const bad = await request(app.getHttpServer()).options('/v1/forms').set('Origin', 'https://evil.example').set('Access-Control-Request-Method', 'GET');
      expect(bad.headers['access-control-allow-origin']).toBeUndefined();
      const sub = await request(app.getHttpServer()).options('/v1/forms').set('Origin', 'https://sentriq-landing.pages.dev.evil.example').set('Access-Control-Request-Method', 'GET');
      expect(sub.headers['access-control-allow-origin']).toBeUndefined();
      expect(restCalls()).toHaveLength(0);
    });
  });
});

describe('throttling over the full pipeline (a fresh app so counters start at zero)', () => {
  let app: INestApplication;
  beforeAll(async () => { app = await build(); });
  afterAll(async () => { await app.close(); });
  it('one session: the 101st request in a minute is 429 and the next session is not affected', async () => {
    const hit = (tok: string) => request(app.getHttpServer()).get(`/v1/forms?tenantId=${T}`).set('authorization', `Bearer ${tok}`);
    let last = 0;
    for (let i = 0; i < 100; i++) last = (await hit('busy-session')).status;
    expect(last).toBe(200);
    const over = await hit('busy-session'); expect(over.status).toBe(429);
    expect((await hit('other-session')).status).toBe(200);
  });
});
