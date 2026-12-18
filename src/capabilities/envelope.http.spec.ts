import 'reflect-metadata';
import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { applyHardening } from '../hardening';
import { enablePortalCors } from '../cors';

// Mocked network only: no real database.
const USER = '55555555-5555-4555-8555-555555555555';
const TENANT = '66666666-6666-4666-8666-666666666666';
const OTHER = '77777777-7777-4777-8777-777777777777';
const MEMBERSHIP = '88888888-8888-4888-8888-888888888888';
const membershipRow = {
  id: USER,
  membershipId: MEMBERSHIP,
  workspaceId: TENANT,
  displayName: 'Envelope User',
  email: 'u@example.com',
  role: 'company_admin',
  status: 'active',
  siteIds: ['99999999-9999-4999-8999-999999999999'],
  membershipLevel: 'company_admin',
  functionalRoles: ['hse_inspector'],
};
const res = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) }) as unknown as Response;

describe('GET /v1/me/capabilities envelope and companyId alias (real AppModule, mocked network)', () => {
  let app: INestApplication;
  let seen: string[] = [];
  beforeAll(async () => {
    process.env.SUPABASE_URL = 'https://ref.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key-for-test';
    process.env.AUTH_CACHE_TTL_SECONDS = '0';
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ bodyParser: false });
    applyHardening(app);
    enablePortalCors(app);
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });
  afterAll(async () => { await app.close(); });
  beforeEach(() => {
    seen = [];
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/auth/v1/user')) return res(200, { id: USER, email: 'u@example.com' });
      if (u.includes('/rest/v1/rpc/my_capabilities')) {
        const args = JSON.parse(String(init?.body ?? '{}')) as { p_tenant?: string; p_site_id?: string | null };
        seen.push(`my_capabilities:${args.p_tenant}:${args.p_site_id ?? 'null'}`);
        return res(200, [
          { capability_key: 'hse.inspections.create', effective: 'allowed', reason_key: 'inherited_allow', scope_type: 'company', scope_detail: null, explicit_deny_reason: null },
          { capability_key: 'hse.dashboard.read', effective: 'allowed', reason_key: 'explicit_allow', scope_type: 'company', scope_detail: null, explicit_deny_reason: null },
          { capability_key: 'hse.actions.close_review.critical', effective: 'denied', reason_key: 'explicit_deny', scope_type: 'company', scope_detail: null, explicit_deny_reason: 'Only the HSE manager closes a critical action' },
          { capability_key: 'catalogue.only.key', effective: 'allowed', reason_key: 'explicit_allow', scope_type: 'company', scope_detail: null, explicit_deny_reason: null },
        ]);
      }
      if (u.includes('/rest/v1/v_memberships')) return res(200, [membershipRow]);
      return res(200, []);
    });
  });
  afterEach(() => jest.restoreAllMocks());
  const get = (q: string) =>
    request(app.getHttpServer()).get('/v1/me/capabilities' + q).set({ authorization: 'Bearer tok-a' });

  it('accepts tenantId, the contract name', async () => {
    const r = await get(`?tenantId=${TENANT}`);
    expect(r.status).toBe(200);
    expect(r.body.tenantId).toBe(TENANT);
  });

  it('accepts companyId, the name the journey client sends', async () => {
    const r = await get(`?companyId=${TENANT}`);
    expect(r.status).toBe(200);
    expect(r.body.tenantId).toBe(TENANT);
  });

  it('prefers tenantId when both are sent, so the contract name wins', async () => {
    const r = await get(`?tenantId=${TENANT}&companyId=${OTHER}`);
    expect(r.status).toBe(200);
    expect(r.body.tenantId).toBe(TENANT);
  });

  it('rejects a missing or malformed companyId with the same clean 400', async () => {
    for (const q of ['', '?companyId=abc', `?companyId=${TENANT}&tenantId=abc`]) {
      const r = await get(q);
      expect(r.status).toBe(400);
      expect(JSON.stringify(r.body)).toContain('invalid_tenant_id');
    }
  });

  it('answers the contracted envelope and keeps every profile field the portal reads', async () => {
    const r = await get(`?companyId=${TENANT}`);
    expect(r.status).toBe(200);
    // Portal-era profile fields, unchanged.
    expect(r.body.user).toEqual({ id: USER, email: 'u@example.com' });
    expect(r.body.membership).toEqual({
      id: MEMBERSHIP,
      level: 'company_admin',
      status: 'active',
      displayName: 'Envelope User',
      siteIds: ['99999999-9999-4999-8999-999999999999'],
      functionalRoles: ['hse_inspector'],
    });
    expect(r.body.entitlements).toBeNull();
    // Contracted envelope, beside them.
    expect(Array.isArray(r.body.items)).toBe(true);
    expect(r.body.items.length).toBeGreaterThan(0);
    const allowed = r.body.items.find((i: { capabilityKey: string }) => i.capabilityKey === 'hse.inspections.create');
    expect(allowed).toEqual({
      capabilityKey: 'hse.inspections.create',
      effective: 'allowed',
      reasonKey: 'inherited_allow',
      scopeType: 'company',
      scopeDetail: null,
      explicitDenyReason: null,
    });
    const denied = r.body.items.find(
      (i: { capabilityKey: string }) => i.capabilityKey === 'hse.actions.close_review.critical',
    );
    expect(denied.effective).toBe('denied');
    expect(denied.reasonKey).toBe('explicit_deny');
    expect(denied.explicitDenyReason).toBe('Only the HSE manager closes a critical action');
    for (const item of r.body.items) {
      expect(Object.keys(item).sort()).toEqual(
        ['capabilityKey', 'effective', 'explicitDenyReason', 'reasonKey', 'scopeDetail', 'scopeType'],
      );
    }
    // The companyId path asks the database once, and answers only the keys the UI checks.
    expect(seen).toEqual([`my_capabilities:${TENANT}:null`]);
    expect(r.body.items.map((i: { capabilityKey: string }) => i.capabilityKey)).not.toContain('catalogue.only.key');
    const allowedByRule = r.body.items.find((i: { capabilityKey: string }) => i.capabilityKey === 'hse.dashboard.read');
    expect(allowedByRule.effective).toBe('allowed');
    // A key the function did not answer fails closed.
    const unanswered = r.body.items.find((i: { capabilityKey: string }) => i.capabilityKey === 'iam.access_rules.manage');
    expect(unanswered).toEqual({
      capabilityKey: 'iam.access_rules.manage',
      effective: 'denied',
      reasonKey: 'unresolved',
      scopeType: null,
      scopeDetail: null,
      explicitDenyReason: null,
    });
  });

  it('forwards a site for site-scoped decisions', async () => {
    const site = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const r = await get(`?companyId=${TENANT}&siteId=${site}`);
    expect(r.status).toBe(200);
    expect(seen).toEqual([`my_capabilities:${TENANT}:${site}`]);
  });

  it('answers 403, not an empty envelope, when the caller has no active membership there', async () => {
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes('/auth/v1/user')) return res(200, { id: USER, email: 'u@example.com' });
      if (u.includes('/rest/v1/rpc/my_capabilities')) return res(403, { code: '42501', message: 'capability_denied' });
      if (u.includes('/rest/v1/v_memberships')) return res(200, [membershipRow]);
      return res(200, []);
    });
    const r = await get(`?tenantId=${TENANT}`);
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.body)).toContain('capability_denied');
    expect(r.body.items).toBeUndefined();
  });

  it('refuses a cross-tenant caller with 403 capability_denied, never an empty 200', async () => {
    // Signed in, but with no membership in the tenant they asked about: the membership read comes back empty.
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes('/auth/v1/user')) return res(200, { id: USER, email: 'u@example.com' });
      if (u.includes('/rest/v1/v_memberships')) return res(200, []);
      // The database is what refuses a caller with no membership: api.my_capabilities raises 42501 for anyone who is
      // neither a member nor the owner who has entered. A 200 here would be a shape the function never returns.
      if (u.includes('/rest/v1/rpc/my_capabilities')) return res(403, { code: '42501', message: 'capability_denied' });
      return res(200, []);
    });
    const r = await get(`?tenantId=${TENANT}`);
    expect(r.status).toBe(403);
    expect(r.body).toEqual({ code: 'capability_denied' });
    expect(r.body.items).toBeUndefined();
    expect(r.body.membership).toBeUndefined();
  });

  it('denies every key and logs when the function is absent, never a 5xx and never an omission', async () => {
    const warned: string[] = [];
    jest.spyOn(Logger.prototype, 'warn').mockImplementation((message: unknown) => { warned.push(String(message)); return undefined; });
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes('/auth/v1/user')) return res(200, { id: USER, email: 'u@example.com' });
      if (u.includes('/rest/v1/rpc/')) return res(404, { code: 'PGRST202', message: 'Could not find the function' });
      if (u.includes('/rest/v1/v_memberships')) return res(200, [membershipRow]);
      return res(200, []);
    });
    const r = await get(`?tenantId=${TENANT}`);
    expect(r.status).toBe(200);
    // The exact body of the fail-closed path: one item per contracted key, every one denied, and the reason says why.
    expect(r.body.items).toHaveLength(18);
    expect(r.body.items.every((i: { effective: string; reasonKey: string }) => i.effective === 'denied' && i.reasonKey === 'unresolved')).toBe(true);
    expect(r.body.items[0]).toEqual({
      capabilityKey: 'platform.workspace.access',
      effective: 'denied',
      reasonKey: 'unresolved',
      scopeType: null,
      scopeDetail: null,
      explicitDenyReason: null,
    });
    // And it says so in the log rather than failing quietly.
    expect(warned.join('\n')).toContain('api.my_capabilities did not answer');
    expect(JSON.stringify(r.body)).not.toContain('"effective":"allowed"');
  });
});
