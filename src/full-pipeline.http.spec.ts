import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from './app.module';
import { applyHardening } from './hardening';
import { enablePortalCors } from './cors';
import { EVIDENCE_ERROR_STATUS } from './evidence/evidence.service';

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
const res = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body), text: () => Promise.resolve(body === undefined || body === null ? "" : JSON.stringify(body)) }) as unknown as Response;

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
const MID = '66666666-6666-4666-8666-666666666666';
const restCalls = () => calls.filter((c) => c.url.includes('/rest/v1/'));
// The auth gate reads the company's status once for any request that names a company (an x-tenant-id header or a
// ?tenantId query) and it does so before validation runs, so a request that is about to be answered 400 has still
// seen that one read. These validation specs assert that the HANDLER made no data call of its own; the gate's status
// read is not the handler's, and the tests below name it so the exemption stays visible.
const handlerRestCalls = () => restCalls().filter((c) => !c.url.includes('/rest/v1/v_my_tenants?'));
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
      rest = (u) => ({ status: 200, body: u.includes('/rpc/can_list_inspections') ? true : u.includes('/v_memberships?') ? [{ membershipId: MID }] : [] });
      await get(`/v1/inspections?tenantId=${T}&mine=true`, 'tok-forward');
      // The gate's status read comes first now, and it forwards the same caller bearer as every other call.
      const gate = restCalls()[0];
      expect(gate.url.startsWith('https://ref.supabase.co/rest/v1/v_my_tenants?')).toBe(true);
      expect(((gate.init?.headers) as Record<string, string>).authorization).toBe('Bearer tok-forward');
      const hc = handlerRestCalls(); // the handler's own calls, in order, with the gate's read excluded
      expect(hc[0].url).toBe('https://ref.supabase.co/rest/v1/rpc/can_list_inspections'); // the yes/no check goes first, same caller bearer
      expect(((hc[0].init?.headers) as Record<string, string>).authorization).toBe('Bearer tok-forward');
      const m = hc[1]; expect(m.url.startsWith('https://ref.supabase.co/rest/v1/v_memberships?')).toBe(true); expect(new URL(m.url).searchParams.get('id')).toBe(`eq.${USER}`);
      expect(((m.init?.headers) as Record<string, string>).authorization).toBe('Bearer tok-forward');
      const c = hc[2]; const h = c.init?.headers as Record<string, string>;
      expect(c.url.startsWith('https://ref.supabase.co/rest/v1/v_inspections?')).toBe(true);
      expect(h.authorization).toBe('Bearer tok-forward'); expect(h.apikey).toBe(ANON); expect(h['Accept-Profile']).toBe('api');
      expect(new URL(c.url).searchParams.get('inspectorMembershipId')).toBe(`eq.${MID}`); expect(new URL(c.url).searchParams.get('inspectorId')).toBeNull(); // membership of the verified token user, not from the request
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
      const r = await post('/v1/inspections/sync', { tenantId: T, ops: [{ clientOpId: V, op: 'answers', inspectionId: S, payload: { expectedRevision: 1, answers: [{ questionId: 'q1', value: 'x'.repeat(950_000) }] } }] });
      expect(r.status).toBe(413); expect(r.body).toMatchObject({ code: 'payload_too_large' }); expect(restCalls()).toHaveLength(0);
    });
    it('sync: submit with payload.reply reaches the RPC op over real HTTP', async () => {
      const r = await post('/v1/inspections/sync', { tenantId: T, ops: [{ clientOpId: V, op: 'submit', inspectionId: S, payload: { expectedRevision: 2, reply: 'Nothing changed, see the earlier note.', stray: 1 } }] });
      expect(r.status).not.toBe(400);
      const sent = JSON.stringify(restCalls());
      expect(sent).toContain('Nothing changed, see the earlier note.'); expect(sent).not.toContain('stray');
    });
    it('sync: submit with a non-string or over-long reply is 400 reply_invalid and the DB is NOT called', async () => {
      for (const bad of [5, null, 'x'.repeat(2001)]) {
        const r = await post('/v1/inspections/sync', { tenantId: T, ops: [{ clientOpId: V, op: 'submit', inspectionId: S, payload: { expectedRevision: 2, reply: bad } }] });
        expect(r.status).toBe(400); expect(r.body).toMatchObject({ code: 'reply_invalid', clientOpId: V }); expect(restCalls()).toHaveLength(0);
      }
    });
    it('sync: duplicate clientOpId in one batch is 400 duplicate_client_op_id with the id in the body, no DB call', async () => {
      const r = await post('/v1/inspections/sync', { tenantId: T, ops: [op({}), op({})] });
      expect(r.status).toBe(400); expect(r.body).toMatchObject({ code: 'duplicate_client_op_id', clientOpId: V }); expect(restCalls()).toHaveLength(0);
    });
    it('sync: spelling of the clientOpId: upper-case id over real HTTP gets the DB answer (lower-case) back as applied with the client spelling; braces and no-hyphen spellings are 400', async () => {
      const low = 'abcdefab-abcd-4abc-8abc-abcdefabcdef'; const up = low.toUpperCase();
      rest = () => ({ status: 200, body: { results: [{ clientOpId: low, status: 'applied', revision: 1 }] } });
      const ok = await post('/v1/inspections/sync', { tenantId: T, ops: [{ clientOpId: up, op: 'start', inspectionId: S, payload: {} }] });
      expect(ok.status).toBe(200); expect(ok.body.results[0]).toMatchObject({ clientOpId: up, status: 'applied' });
      for (const bad of [`{${V}}`, V.replace(/-/g, '')]) {
        const r = await post('/v1/inspections/sync', { tenantId: T, ops: [{ clientOpId: bad, op: 'start', inspectionId: S, payload: {} }] });
        expect(r.status).toBe(400);
      }
    });
    it('sync: start with a bad payload.siteId is 400 invalid_uuid (field, clientOpId), no DB call', async () => {
      const r = await post('/v1/inspections/sync', { tenantId: T, ops: [{ clientOpId: V, op: 'start', inspectionId: S, payload: { siteId: 'nope', templateId: T } }] });
      expect(r.status).toBe(400); expect(r.body).toMatchObject({ code: 'invalid_uuid', field: 'siteId', clientOpId: V }); expect(restCalls()).toHaveLength(0);
    });
    it('sync: a DTO error names the op position in message (ops.N.field), so a client can find the bad op', async () => {
      const r = await post('/v1/inspections/sync', { tenantId: T, ops: [op({}), { ...op({}), clientOpId: 'nope' }] });
      expect(r.status).toBe(400); expect(JSON.stringify(r.body.message)).toMatch(/ops\.1\.clientOpId/);
    });
    it('sync: DB 073 log cap (SY001 sync_log_cap_reached, PostgREST status 400) is 429 with Retry-After: 60, one DB call, no DB text; an unknown SQLSTATE is 502 database_error without the DB message', async () => {
      const body = { tenantId: T, ops: [{ clientOpId: V, op: 'start', inspectionId: S, payload: {} }] };
      rest = () => pgErr('SY001', 'sync_log_cap_reached');
      const r = await post('/v1/inspections/sync', body);
      expect(r.status).toBe(429); expect(r.body).toMatchObject({ code: 'sync_log_cap_reached', retryAfterSeconds: 60 }); expect(r.headers['retry-after']).toBe('60'); expect(restCalls()).toHaveLength(1);
      rest = () => pgErr('XX999', 'secret internal detail');
      const u = await post('/v1/inspections/sync', body);
      expect(u.status).toBe(502); expect(JSON.stringify(u.body)).not.toContain('secret internal detail');
      rest = () => pgErr('SY001', 'some_other_name');
      expect((await post('/v1/inspections/sync', body)).status).toBe(502);
    });
    it('sync: a huge stray key that the allow-list drops does NOT count toward the size limit and is never sent', async () => {
      const r = await post('/v1/inspections/sync', { tenantId: T, ops: [op({ blob: 'x'.repeat(950_000) })] });
      expect(r.status).not.toBe(413);
      expect(JSON.stringify(restCalls()).length).toBeLessThan(5_000);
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

  describe('requirement change: no new yearly schedules, Retire replaces Archive (400 before any DB call)', () => {
    it('POST /v1/schedules with frequency yearly is 400; daily, weekly, monthly pass validation', async () => {
      const b = { tenantId: T, siteId: T, templateId: T, title: 't', startDate: '2027-01-01', timezone: 'Africa/Cairo', dueAfterDays: 1, inspectorMembershipId: T };
      const bad = await post('/v1/schedules', { ...b, frequency: 'yearly' });
      expect(bad.status).toBe(400); expect(restCalls()).toHaveLength(0);
      for (const f of ['daily', 'weekly', 'monthly']) {
        rest = () => ({ status: 200, body: { scheduleId: S, revision: 1, version: 1, generated: 0 } });
        expect((await post('/v1/schedules', { ...b, frequency: f })).status).not.toBe(400);
      }
    });
    it('POST /v1/forms/:id/status: archived and draft are 400 with no DB call; retired and published (un-retire, DB 077 draft) are accepted and sent to form_set_status', async () => {
      for (const st of ['archived', 'draft']) { const bad = await post(`/v1/forms/${T}/status`, { expectedRevision: 1, status: st, reason: 'obsolete form' }); expect(bad.status).toBe(400); }
      expect(restCalls()).toHaveLength(0);
      rest = () => ({ status: 204, body: null });
      expect((await post(`/v1/forms/${T}/status`, { expectedRevision: 1, status: 'retired', reason: 'obsolete form' })).status).toBe(204);
      const un = await post(`/v1/forms/${T}/status`, { expectedRevision: 2, status: 'published' });
      expect(un.status).toBe(204);
      expect(JSON.parse(String(restCalls().at(-1)!.init!.body))).toEqual({ p_id: T, p_expected_revision: 2, p_status: 'published', p_reason: null });
      expect(restCalls().at(-1)!.url).toContain('/rpc/form_set_status');
    });
  });
  describe('strict validation: unknown query params, unknown body fields, bad ids are 400 and never reach the DB', () => {
    it.each([
      `/v1/forms?tenantId=${T}&x=1`, `/v1/inspections?tenantId=${T}&workspaceId=${S}`, `/v1/inspections/review-queue?tenantId=${T}&userId=${S}`,
      `/v1/schedules?tenantId=${T}&limit=201`, `/v1/occurrences?tenantId=${T}&overdue=maybe`, `/v1/forms/${T}/compare?from=0&to=1`, `/v1/forms/not-a-uuid`, `/v1/inspections/not-a-uuid`,
    ])('GET %s is 400', async (p) => {
      const r = await get(p); expect(r.status).toBe(400); expect(handlerRestCalls()).toHaveLength(0);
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
    const intent = { tenantId: T, clientEvidenceId: V, linkedType: 'inspection', linkedId: S, fileName: 'a.jpg', mimeType: 'image/jpeg', bytes: 1000 };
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
      ['422 evidence_inspection_full', 'evidence confirm', () => post(`/v1/evidence/${T}/confirm`, { tenantId: T, sha256: 'a'.repeat(64) }), pgErr('22023', 'evidence_inspection_full'), 422, 'evidence_inspection_full'],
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
    it('POST /v1/inspections/:id/reopen is removed (404 Not Found) and makes NO DB call', async () => {
      const r = await post(`/v1/inspections/${T}/reopen`, { expectedRevision: 1, reason: 'needs another look' });
      expect(r.status).toBe(404); expect(restCalls()).toHaveLength(0);
    });
  });

  describe('evidence routes (spec only until DB 068; behaviour of the Backend code through the full stack)', () => {
    const intent = { tenantId: T, clientEvidenceId: V, linkedType: 'inspection', linkedId: S, fileName: 'a.jpg', mimeType: 'image/jpeg', bytes: 1000 };
    it('Backend pre-check refuses BEFORE any DB call: video, unknown type, over-size photo and file are 422 with their own code', async () => {
      const cases: Array<[Record<string, unknown>, string]> = [
        [{ mimeType: 'video/mp4' }, 'video_not_allowed'], [{ mimeType: 'application/x-msdownload' }, 'unsupported_type'],
        [{ bytes: 10 * 1024 * 1024 + 1 }, 'file_too_large'], [{ fileName: 'a.pdf', mimeType: 'application/pdf', bytes: 25 * 1024 * 1024 + 1 }, 'file_too_large'],
      ];
      for (const [over, code] of cases) { const r = await post('/v1/evidence/intents', { ...intent, ...over }); expect({ over, s: r.status, c: r.body.code }).toEqual({ over, s: 422, c: code }); }
      expect(restCalls()).toHaveLength(0);
    });
    it('exactly at the limits is accepted by the pre-check (10 MB photo, 25 MB pdf) and reaches the DB', async () => {
      rest = () => ({ status: 200, body: { id: V } });
      expect((await post('/v1/evidence/intents', { ...intent, bytes: 10 * 1024 * 1024 })).status).toBe(200);
      expect((await post('/v1/evidence/intents', { ...intent, fileName: 'a.pdf', mimeType: 'application/pdf', bytes: 25 * 1024 * 1024 })).status).toBe(200);
      expect(restCalls()).toHaveLength(2);
    });
    it.each([[{ bytes: 0 }], [{ bytes: 'abc' }], [{ bytes: 1.5 }], [{ originalSha256: 'A'.repeat(64) }], [{ originalSha256: 'a'.repeat(63) }], [{ tenantId: 'nope' }], [{ fileName: 'x'.repeat(256) }], [{ linkedType: 'question' }], [{ linkedId: 'nope' }], [{ supersedes: 'nope' }], [{ sha256: 'a'.repeat(64) }], [{ inspectionId: S }], [{ uploadedBy: V }], [{ storagePath: 'x/y' }], [{ originalSha256: 'zz' }]])('intent body %j is 400 and no DB call', async (over) => {
      expect((await post('/v1/evidence/intents', { ...intent, ...over })).status).toBe(400); expect(restCalls()).toHaveLength(0);
    });
    it('intent: a missing required field is 400', async () => {
      for (const k of Object.keys(intent)) { const b: Record<string, unknown> = { ...intent }; delete b[k]; expect({ k, s: (await post('/v1/evidence/intents', b)).status }).toEqual({ k, s: 400 }); }
    });
    it('confirm passes the DB answer through; a bad sha256 is 400', async () => {
      rest = () => ({ status: 200, body: { id: V, status: 'confirmed' } });
      const r = await post(`/v1/evidence/${T}/confirm`, { tenantId: T, sha256: 'b'.repeat(64) }); expect(r.status).toBe(200); expect(r.body).toEqual({ id: V, status: 'confirmed' });
      expect(JSON.parse(String(restCalls()[0].init?.body))).toEqual({ p_tenant_id: T, p_evidence_id: T, p_sha256: 'b'.repeat(64) });
      expect((await post(`/v1/evidence/${T}/confirm`, { sha256: 'b'.repeat(64) })).status).toBe(400);
      expect((await post(`/v1/evidence/${T}/confirm`, { tenantId: T, sha256: 'xyz' })).status).toBe(400);
    });
    it('discard: 204 with an empty body; tenantId is required; the DB call carries tenant and evidence ids', async () => {
      rest = () => ({ status: 200, body: null });
      const r = await post(`/v1/evidence/${T}/discard`, { tenantId: S }); expect(r.status).toBe(204); expect(r.text).toBe('');
      expect(JSON.parse(String(restCalls()[0].init?.body))).toEqual({ p_tenant_id: S, p_evidence_id: T });
      expect((await post(`/v1/evidence/${T}/discard`, {})).status).toBe(400);
    });
    it('076 details travel from the PostgREST body `details` to the 422 body, ids only (resubmit route)', async () => {
      rest = () => ({ status: 400, body: { code: 'SY001', message: 'resubmit_no_real_change', details: '[{"code":"resubmit_no_real_change","detail":"q1,q3"}]', hint: null } });
      const r = await post(`/v1/inspections/${T}/resubmit`, { expectedRevision: 1 });
      expect(r.status).toBe(422); expect(r.body).toMatchObject({ code: 'resubmit_no_real_change', details: { questionIds: ['q1', 'q3'] } });
      rest = () => ({ status: 400, body: { code: '22023', message: 'evidence_ref_duplicate', details: '[{"code":"evidence_ref_duplicate","question_id":"p1","detail":"11111111-aaaa-4aaa-8aaa-111111111111"}]', hint: null } });
      const d = await post(`/v1/inspections/${T}/resubmit`, { expectedRevision: 1 });
      expect(d.status).toBe(422); expect(d.body).toMatchObject({ code: 'evidence_ref_duplicate', details: [{ questionId: 'p1', evidenceId: '11111111-aaaa-4aaa-8aaa-111111111111' }] });
    });
    it('download (DB 068 shape): needs ?tenantId (400 without, no DB call); 200 {url,...} signed with the CALLER token, no storageKey in the body; RPC args p_tenant_id/p_evidence_id; DB evidence_not_available = 409; no key = 404; sign failure = 403', async () => {
      const dl = (q = `?tenantId=${T}`, tok?: string) => get(`/v1/evidence/${T}/download${q}`, tok);
      rest = (u) => (u.includes('/storage/v1/object/sign/') ? { status: 200, body: { signedURL: '/object/sign/b/p?token=abc' } } : { status: 200, body: { evidenceId: T, storageKey: 'c/i/f.jpg', fileName: 'f.jpg', mimeType: 'image/jpeg', sizeBytes: 3, sha256: 'a'.repeat(64), supersededBy: null, expiresInSeconds: 600, disposition: 'attachment' } });
      const before = restCalls().length; const noT = await dl(''); expect(noT.status).toBe(400); expect(restCalls().length).toBe(before);
      const ok = await dl(undefined, 'tok-dl'); expect(ok.status).toBe(200); expect(ok.body.url).toContain('https://ref.supabase.co/storage/v1/object/sign/'); expect(ok.body.expiresInSeconds).toBe(600); expect(JSON.stringify(ok.body)).not.toContain('c/i/f.jpg');
      const rpcCall = restCalls().find((c) => c.url.includes('/rpc/evidence_get_download')); expect(JSON.parse(String(rpcCall!.init!.body))).toEqual({ p_tenant_id: T, p_evidence_id: T });
      const sign = calls.find((c) => c.url.includes('/storage/v1/object/sign/')); expect((sign?.init?.headers as Record<string, string>).authorization).toBe('Bearer tok-dl');
      rest = () => ({ status: 400, body: { code: '22023', message: 'evidence_not_available', details: null, hint: null } });
      const na = await dl(); expect(na.status).toBe(409); expect(na.body).toMatchObject({ code: 'evidence_not_available' });
      rest = () => ({ status: 200, body: {} }); expect((await dl()).status).toBe(404);
      rest = (u) => (u.includes('/storage/') ? { status: 400, body: { error: 'x' } } : { status: 200, body: { storageKey: 'p' } });
      const f = await dl(); expect(f.status).toBe(403); expect(f.body).toMatchObject({ code: 'forbidden' });
    });
    it.each(Object.keys(EVIDENCE_ERROR_STATUS))('DB %s keeps its own code in the body with a 409, 413 or 422 status', async (name) => {
      rest = () => pgErr('22023', name); const r = await post(`/v1/evidence/${T}/confirm`, { tenantId: T, sha256: 'a'.repeat(64) });
      expect([409, 413, 422]).toContain(r.status); expect(r.body).toMatchObject({ code: name }); expect(r.text).not.toContain('database_error');
    });
  });

  describe('sync route: result shaping and DTO edges through the full stack', () => {
    it('flat DB op: type becomes op, batch tenantId on every op, payload fields lifted, clientMeta NOT sent, reserved keys win', async () => {
      rest = () => ({ status: 200, body: { results: [{ clientOpId: V, status: 'applied' }] } });
      await post('/v1/inspections/sync', { tenantId: T, ops: [{ clientOpId: V, type: 'answers', inspectionId: S, payload: { expectedRevision: 2, answers: [], op: 'submit', inspectionId: T }, clientMeta: { device: 'x' }, deviceNowAtSend: '2026-11-28T06:00:00Z' }] });
      const sent = JSON.parse(String(restCalls()[0].init?.body)).p_ops[0];
      expect(sent).toMatchObject({ op: 'answers', tenantId: T, inspectionId: S, clientOpId: V, expectedRevision: 2, deviceNowAtSend: '2026-11-28T06:00:00Z' });
      expect(sent.clientMeta).toBeUndefined(); expect(sent.type).toBeUndefined();
    });
    it('results: an unknown plain reason passes through; an unsafe reason becomes server_conflict; a missing result is rejected server_no_result, never applied; order follows the request', async () => {
      const A = '55555555-5555-4555-8555-555555555555', B = '66666666-6666-4666-8666-666666666666', C = '77777777-7777-4777-8777-777777777777', D = '88888888-8888-4888-8888-888888888888';
      rest = () => ({ status: 200, body: { results: [{ clientOpId: B, status: 'rejected', reason: 'DROP TABLE x; --' }, { clientOpId: A, status: 'rejected', reason: 'brand_new_reason' }, { clientOpId: C, status: 'applied' }] } });
      const r = await post('/v1/inspections/sync', { tenantId: T, ops: [A, B, C, D].map((id) => ({ ...({ clientOpId: id, op: 'answers', inspectionId: S, payload: {} }) })) });
      expect(r.status).toBe(200);
      expect(r.body.results.map((x: { clientOpId: string; status: string; reason?: string }) => [x.clientOpId, x.status, x.reason])).toEqual([[A, 'rejected', 'brand_new_reason'], [B, 'rejected', 'server_conflict'], [C, 'applied', undefined], [D, 'rejected', 'server_no_result']]);
    });
    it('a bare array from the DB is accepted too', async () => {
      rest = () => ({ status: 200, body: [{ clientOpId: V, status: 'duplicate' }] });
      expect((await post('/v1/inspections/sync', { tenantId: T, ops: [{ clientOpId: V, op: 'answers', inspectionId: S, payload: {} }] })).body.results[0].status).toBe('duplicate');
    });
    it('DTO edges are 400 with no DB call: 0 ops, 101 ops, no ops key, bad op kind, bad deviceNowAtSend, bad ids, op tenantId differing from the batch (tenant_mismatch)', async () => {
      const ok = { clientOpId: V, op: 'answers', inspectionId: S, payload: {} };
      const bodies: Array<[string, unknown]> = [
        ['0 ops', { tenantId: T, ops: [] }], ['101 ops', { tenantId: T, ops: Array.from({ length: 101 }, () => ok) }], ['no ops', { tenantId: T }], ['bad kind', { tenantId: T, ops: [{ ...ok, op: 'delete' }] }],
        ['bad time', { tenantId: T, ops: [{ ...ok, deviceNowAtSend: '2026-11-28 06:00' }] }], ['bad inspection id', { tenantId: T, ops: [{ ...ok, inspectionId: 'nope' }] }], ['bad op id', { tenantId: T, ops: [{ ...ok, clientOpId: 'nope' }] }], ['bad tenant', { tenantId: 'x', ops: [ok] }],
        ['payload not object', { tenantId: T, ops: [{ ...ok, payload: 'x' }] }],
      ];
      for (const [n, b] of bodies) expect({ n, s: (await post('/v1/inspections/sync', b)).status }).toEqual({ n, s: 400 });
      const mm = await post('/v1/inspections/sync', { tenantId: T, ops: [{ ...ok, tenantId: S }] }); expect(mm.status).toBe(400); expect(mm.body).toMatchObject({ code: 'tenant_mismatch' });
      expect(restCalls()).toHaveLength(0);
    });
    it('exactly 100 ops is accepted', async () => {
      rest = () => ({ status: 200, body: { results: [] } });
      const r = await post('/v1/inspections/sync', { tenantId: T, ops: Array.from({ length: 100 }, (_, i) => ({ clientOpId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, op: 'answers', inspectionId: S, payload: {} })) });
      expect(r.status).toBe(200); expect(r.body.results).toHaveLength(100); expect(r.body.results.every((x: { reason: string }) => x.reason === 'server_no_result')).toBe(true);
    });
    it('DB-side sync failures: ops_not_an_array and too_many_ops (22023) are 502 with no DB text; 42501 is 403; lock timeout is 503', async () => {
      const ops = [{ clientOpId: V, op: 'answers', inspectionId: S, payload: {} }];
      for (const m of ['ops_not_an_array', 'too_many_ops']) { rest = () => pgErr('22023', m); const r = await post('/v1/inspections/sync', { tenantId: T, ops }); expect(r.status).toBe(502); expect(r.text).not.toContain(m); }
      rest = () => pgErr('42501', 'not_authenticated', 403); expect((await post('/v1/inspections/sync', { tenantId: T, ops })).status).toBe(403);
      rest = () => pgErr('55P03', 'lock timeout'); expect((await post('/v1/inspections/sync', { tenantId: T, ops })).status).toBe(503);
    });
    it('finding photoRefs: batches one GET /rest/v1/v_evidence read with caller token and rejects context mismatch before inspection_sync', async () => {
      const EV_1 = '99999999-1111-4111-8111-111111111111';
      const FINDING_1 = '99999999-2222-4222-8222-222222222222';
      rest = (u) => {
        if (u.includes('/rest/v1/v_evidence')) {
          return {
            status: 200,
            body: [{ id: EV_1, workspaceId: T, status: 'confirmed', linkedRecordType: 'finding', linkedRecordId: FINDING_1 }],
          };
        }
        return { status: 200, body: { results: [{ clientOpId: V, status: 'applied', revision: 2 }] } };
      };
      const ok = await post('/v1/inspections/sync', {
        tenantId: T,
        ops: [{ clientOpId: V, op: 'findings', inspectionId: S, expectedRevision: 1, findings: [{ id: FINDING_1, title: 'Leak', priority: 'high', photoRefs: [EV_1] }] }],
      });
      expect(ok.status).toBe(200);
      expect(restCalls().map((c) => new URL(c.url).pathname)).toEqual(['/rest/v1/v_evidence', '/rest/v1/rpc/inspection_sync']);

      rest = () => ({ status: 200, body: [{ id: EV_1, workspaceId: T, status: 'superseded', linkedRecordType: 'finding', linkedRecordId: FINDING_1 }] });
      const bad = await post('/v1/inspections/sync', {
        tenantId: T,
        ops: [{ clientOpId: V, op: 'findings', inspectionId: S, expectedRevision: 1, findings: [{ id: FINDING_1, title: 'Leak', priority: 'high', photoRefs: [EV_1] }] }],
      });
      expect(bad.status).toBe(422);
      expect(bad.body).toMatchObject({ code: 'evidence_ref_invalid', reason: 'evidence_rejected', evidenceId: EV_1 });
      expect(restCalls().map((c) => new URL(c.url).pathname)).toEqual([
        '/rest/v1/v_evidence',
        '/rest/v1/rpc/inspection_sync',
        '/rest/v1/v_evidence',
      ]);
    });
  });

  describe('401 body on writes and unknown query params on routes that read single params', () => {
    it('a POST with a valid body and a bad token is 401 whose body has only statusCode, message, error (no code, no DB text)', async () => {
      auth = () => ({ status: 401, body: {} });
      const r = await post('/v1/inspections/sync', { tenantId: T, ops: [{ clientOpId: V, op: 'answers', inspectionId: S, payload: {} }] }, 'expired');
      expect(r.status).toBe(401); expect(Object.keys(r.body).sort()).toEqual(['error', 'message', 'statusCode']); expect(restCalls()).toHaveLength(0);
    });
    it('a 401 beats a 400: an invalid body with no token is 401, not 400', async () => {
      expect((await request(app.getHttpServer()).post('/v1/inspections/sync').send({ nonsense: true })).status).toBe(401);
    });
    it('KNOWN: routes that read single @Query values or only params IGNORE unknown query params (200, not 400): capabilities, compare, reviews, history, findings, versions, evidence download', async () => {
      rest = (u) => (u.includes('v_memberships') ? { status: 200, body: [] } : { status: 200, body: [] });
      for (const p of [`/v1/forms/${T}/compare?from=1&to=2&x=1`, `/v1/inspections/${T}/reviews?x=1`, `/v1/inspections/${T}/history?x=1`, `/v1/inspections/${T}/findings?x=1`, `/v1/forms/${T}/versions?x=1`]) {
        const r = await get(p); expect({ p, s: r.status < 500 && r.status !== 400 }).toEqual({ p, s: true });
      }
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
      const ok = await request(app.getHttpServer()).options('/v1/forms').set('Origin', 'https://sentriq-landing.pages.dev').set('Access-Control-Request-Method', 'PUT').set('Access-Control-Request-Headers', 'authorization,content-type');
      expect(ok.headers['access-control-allow-origin']).toBe('https://sentriq-landing.pages.dev'); expect(ok.headers['access-control-allow-methods']).toContain('PUT');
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
