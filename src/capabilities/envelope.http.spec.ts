import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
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
      if (u.includes('/rest/v1/rpc/effective_permission')) {
        const args = JSON.parse(String(init?.body ?? '{}')) as { p_capability: string };
        seen.push(`effective_permission:${args.p_capability}`);
        if (args.p_capability === 'hse.inspections.create') return res(200, [{ allowed: true, reason_key: 'inherited_allow' }]);
        if (args.p_capability === 'hse.dashboard.read') return res(200, [{ allowed: true, reason_key: 'explicit_allow' }]);
        if (args.p_capability === 'hse.actions.close_review.critical') return res(200, [{ allowed: false, reason_key: 'explicit_deny' }]);
        return res(200, [{ allowed: false, reason_key: 'inherited_deny' }]);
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
    for (const item of r.body.items) {
      expect(Object.keys(item).sort()).toEqual(
        ['capabilityKey', 'effective', 'explicitDenyReason', 'reasonKey', 'scopeDetail', 'scopeType'],
      );
    }
    // The companyId path asks the database, it does not answer from a hardcoded table.
    expect(seen).toContain('effective_permission:hse.inspections.create');
    expect(seen).not.toContain('authorize:hse.dashboard.read');
    const allowedByRule = r.body.items.find((i: { capabilityKey: string }) => i.capabilityKey === 'hse.dashboard.read');
    expect(allowedByRule.effective).toBe('allowed');
  });

  it('answers every item as denied when the evaluators fail, never a 5xx and never an omission', async () => {
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes('/auth/v1/user')) return res(200, { id: USER, email: 'u@example.com' });
      if (u.includes('/rest/v1/rpc/')) return res(404, { code: 'PGRST202', message: 'Could not find the function' });
      if (u.includes('/rest/v1/v_memberships')) return res(200, [membershipRow]);
      return res(200, []);
    });
    const r = await get(`?tenantId=${TENANT}`);
    expect(r.status).toBe(200);
    expect(r.body.items.length).toBeGreaterThan(0);
    expect(r.body.items.every((i: { effective: string }) => i.effective === 'denied')).toBe(true);
  });
});
