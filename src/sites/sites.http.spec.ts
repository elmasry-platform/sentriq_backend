import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { applyHardening } from '../hardening';
import { SitesService } from './sites.service';
import { PostgrestService } from '../supabase/postgrest.service';

const T = '33333333-3333-4333-8333-333333333333';
const U = '11111111-1111-4111-8111-111111111111';

describe('SitesService', () => {
  it('reads the caller-scoped rows and returns only id, name, code and status', async () => {
    const calls: Array<{ resource: string; query: Record<string, string>; token: string; profile: string }> = [];
    const postgrest = {
      select: async (resource: string, query: Record<string, string>, token: string, profile: string) => {
        calls.push({ resource, query, token, profile });
        return [{ id: 's1', name: 'QA Site 2', code: 'QA-S2', status: 'active', workspaceId: T, city: 'Cairo' }];
      },
    } as unknown as PostgrestService;
    const out = await new SitesService(postgrest).list('tok', T);
    expect(calls).toHaveLength(1);
    expect(calls[0].resource).toBe('v_sites');
    expect(calls[0].profile).toBe('api');
    expect(calls[0].token).toBe('tok');
    expect(calls[0].query).toEqual({ workspaceId: `eq.${T}`, select: 'id,name,code,status', order: 'name.asc' });
    expect(out).toEqual([{ id: 's1', name: 'QA Site 2', code: 'QA-S2', status: 'active' }]);
  });

  it('an empty or non-array answer is an empty list, never an error', async () => {
    const postgrest = { select: async () => null } as unknown as PostgrestService;
    expect(await new SitesService(postgrest).list('tok', T)).toEqual([]);
  });
});

describe('GET /v1/sites over HTTP (sent to DB (mock))', () => {
  const USER = { id: U, email: 'u@example.com' };
  let app: INestApplication;
  let seen: Array<{ url: string; headers: Record<string, string> }>;
  const authResponse = { ok: true, status: 200, json: () => Promise.resolve(USER) } as unknown as Response;

  beforeAll(async () => {
    process.env.SUPABASE_URL = 'https://ref.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    applyHardening(app);
    await app.init();
  });
  afterAll(async () => { await app.close(); });

  beforeEach(() => {
    seen = [];
    jest.spyOn(globalThis, 'fetch').mockImplementation((url: unknown, init?: { headers?: Record<string, string> }) => {
      const u = String(url);
      if (u.includes('/auth/v1/user')) return Promise.resolve(authResponse);
      if (u.includes('/rest/v1/v_sites')) {
        seen.push({ url: u, headers: (init?.headers ?? {}) as Record<string, string> });
        const body = JSON.stringify([
          { id: '2f42ca82-3c8d-45ac-8565-1eeb13e44ae3', name: 'QA Site 2', code: 'QA-S2', status: 'active' },
          { id: '2f52f0c1-90c1-4546-ad66-f51dc3a03635', name: 'QA Site 1', code: 'QA-S1', status: 'active' },
        ]);
        return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(body), json: () => Promise.resolve(JSON.parse(body)) } as unknown as Response);
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ message: 'unexpected call' }), text: () => Promise.resolve('{}') } as unknown as Response);
    });
  });
  afterEach(() => jest.restoreAllMocks());

  const get = (qs: string) => request(app.getHttpServer()).get(`/v1/sites${qs}`).set('Authorization', 'Bearer tok');

  it('returns the named sites for the tenant, read with the caller token through api.v_sites', async () => {
    const res = await get(`?tenantId=${T}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { id: '2f42ca82-3c8d-45ac-8565-1eeb13e44ae3', name: 'QA Site 2', code: 'QA-S2', status: 'active' },
      { id: '2f52f0c1-90c1-4546-ad66-f51dc3a03635', name: 'QA Site 1', code: 'QA-S1', status: 'active' },
    ]);
    expect(seen).toHaveLength(1);
    const url = new URL(seen[0].url);
    expect(url.pathname).toBe('/rest/v1/v_sites');
    expect(url.searchParams.get('workspaceId')).toBe(`eq.${T}`);
    expect(url.searchParams.get('select')).toBe('id,name,code,status');
    expect(url.searchParams.get('order')).toBe('name.asc');
    expect(seen[0].headers.authorization).toBe('Bearer tok');
    expect(seen[0].headers['Accept-Profile']).toBe('api');
  });

  it('refuses a missing or malformed tenantId with 400 invalid_tenant_id before any database call', async () => {
    for (const qs of ['', '?tenantId=', '?tenantId=not-a-uuid']) {
      seen = [];
      const res = await get(qs);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: 'invalid_tenant_id' });
      expect(seen).toHaveLength(0);
    }
  });

  it('requires a bearer token', async () => {
    const res = await request(app.getHttpServer()).get(`/v1/sites?tenantId=${T}`);
    expect(res.status).toBe(401);
  });
});
