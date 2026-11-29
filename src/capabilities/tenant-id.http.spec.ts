import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { applyHardening } from '../hardening';
import { enablePortalCors } from '../cors';

// Mocked network only: no real database.
const USER = '44444444-4444-4444-8444-444444444444';
const res = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) }) as unknown as Response;
describe('GET /v1/me/capabilities tenantId (real AppModule, mocked network)', () => {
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
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/auth/v1/user')) return res(200, { id: USER, email: 'u@example.com' });
      return res(200, []);
    });
  });
  afterEach(() => jest.restoreAllMocks());
  const get = (q: string) => request(app.getHttpServer()).get('/v1/me/capabilities' + q).set({ authorization: 'Bearer tok-a' });
  it('missing or malformed tenantId is a clean 400 invalid_tenant_id, not the raw pipe message', async () => {
    for (const q of ['', '?tenantId=abc']) {
      const r = await get(q);
      expect(r.status).toBe(400);
      expect(JSON.stringify(r.body)).toContain('invalid_tenant_id');
      expect(JSON.stringify(r.body)).not.toContain('UUID is not a string');
    }
  });
});
