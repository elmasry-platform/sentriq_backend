import 'reflect-metadata';
import { Controller, Get, UseGuards } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { IdentityService } from './identity.service';
import { SupabaseAuthGuard } from './supabase-auth.guard';
import { APP_CONFIG, validateEnv } from '../config/env';
import { PostgrestService } from '../supabase/postgrest.service';

@Controller('p') @UseGuards(SupabaseAuthGuard) class P { @Get() g() { return { ok: 1 }; } }
const boot = async (authCacheSeconds?: number) => {
  const mod = await Test.createTestingModule({ controllers: [P], providers: [IdentityService, SupabaseAuthGuard, { provide: PostgrestService, useValue: { select: jest.fn().mockResolvedValue([]) } }, { provide: APP_CONFIG, useValue: { port: 1, nodeEnv: 'test', supabaseUrl: 'https://ref.supabase.co', supabaseAnonKey: 'anon', authCacheSeconds } }] }).compile();
  const app = mod.createNestApplication(); await app.init(); return app;
};
const ok = (status: number) => jest.fn().mockResolvedValue({ ok: status < 300, status, json: () => Promise.resolve({ id: 'u1' }) } as unknown as Response);

describe('auth guard with the optional token cache over HTTP (Supabase Auth mocked: nothing touches a database)', () => {
  afterEach(() => jest.restoreAllMocks());
  it('off by default (authCacheSeconds omitted): two requests, two Supabase Auth calls', async () => {
    const f = jest.spyOn(globalThis, 'fetch').mockImplementation(ok(200)); const app = await boot();
    try { for (let i = 0; i < 2; i++) expect((await request(app.getHttpServer()).get('/p').set('Authorization', 'Bearer t1')).status).toBe(200); expect(f).toHaveBeenCalledTimes(2); } finally { await app.close(); }
  });
  it('on when an explicit TTL is set (15s here): two requests with the same token make one Supabase Auth call; a missing or rejected token is still 401', async () => {
    const f = jest.spyOn(globalThis, 'fetch').mockImplementation(ok(200)); const app = await boot(15);
    try {
      for (let i = 0; i < 2; i++) expect((await request(app.getHttpServer()).get('/p').set('Authorization', 'Bearer t1')).status).toBe(200);
      expect(f).toHaveBeenCalledTimes(1);
      expect((await request(app.getHttpServer()).get('/p')).status).toBe(401);
      f.mockImplementation(ok(401));
      expect((await request(app.getHttpServer()).get('/p').set('Authorization', 'Bearer other')).status).toBe(401);
    } finally { await app.close(); }
  });
  it('env: AUTH_CACHE_TTL_SECONDS defaults to 0 (off) and must be 0 to 60', () => {
    const base = { SUPABASE_URL: 'https://ref.supabase.co', SUPABASE_ANON_KEY: 'k' };
    expect(validateEnv(base).authCacheSeconds).toBe(0);
    expect(validateEnv({ ...base, AUTH_CACHE_TTL_SECONDS: '0' }).authCacheSeconds).toBe(0);
    expect(validateEnv({ ...base, AUTH_CACHE_TTL_SECONDS: '30' }).authCacheSeconds).toBe(30);
    for (const bad of ['-1', '61', 'x', '1.5e1']) expect(() => validateEnv({ ...base, AUTH_CACHE_TTL_SECONDS: bad })).toThrow();
  });
});
