import 'reflect-metadata';
import { Controller, Get, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { bearerOf, throttlerOptions, THROTTLE_LIMITS, tokenTracker } from './throttle';
import { applyHardening } from './hardening';

@Controller('t') class T { @Get() g() { return { ok: 1 }; } }
const boot = async (limits: typeof THROTTLE_LIMITS) => {
  @Module({ imports: [ThrottlerModule.forRoot(throttlerOptions(limits))], controllers: [T], providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }] }) class M {}
  const mod = await Test.createTestingModule({ imports: [M] }).compile();
  const app = mod.createNestApplication(); applyHardening(app); await app.init(); return app;
};
const get = (app: { getHttpServer: () => never }, tok?: string, ip = '10.0.0.1') => { const r = request(app.getHttpServer()).get('/t').set('X-Forwarded-For', ip); return tok ? r.set('Authorization', `Bearer ${tok}`) : r; };

describe('throttling: per IP and per session (in-memory, one instance)', () => {
  it('defaults: IP 300 per minute, token 100 per minute', () => { expect(THROTTLE_LIMITS).toEqual({ ip: { ttl: 60_000, limit: 300 }, token: { ttl: 60_000, limit: 100 } }); });
  it('helpers: bearer parsing and a hashed tracker that never contains the token', () => {
    expect(bearerOf({ headers: { authorization: 'Bearer abc' } })).toBe('abc');
    expect(bearerOf({ headers: { authorization: 'bearer abc' } })).toBe('abc');
    expect(bearerOf({ headers: { authorization: 'Basic abc' } })).toBeUndefined();
    expect(bearerOf({ headers: {} })).toBeUndefined();
    expect(tokenTracker('secret-token')).not.toContain('secret'); expect(tokenTracker('a')).not.toBe(tokenTracker('b')); expect(tokenTracker('a')).toBe(tokenTracker('a'));
  });
  it('a busy session is stopped at its own limit (429) while another session on the SAME IP still passes', async () => {
    const app = await boot({ ip: { ttl: 60_000, limit: 50 }, token: { ttl: 60_000, limit: 3 } });
    try {
      for (let i = 0; i < 3; i++) expect((await get(app as never, 'tokA')).status).toBe(200);
      expect((await get(app as never, 'tokA')).status).toBe(429);
      expect((await get(app as never, 'tokB')).status).toBe(200);
    } finally { await app.close(); }
  });
  it('rotating fake tokens does not escape the IP bucket; other IPs are unaffected', async () => {
    const app = await boot({ ip: { ttl: 60_000, limit: 4 }, token: { ttl: 60_000, limit: 100 } });
    try {
      for (let i = 0; i < 4; i++) expect((await get(app as never, `fake${i}`, '10.0.0.9')).status).toBe(200);
      expect((await get(app as never, 'fake-new', '10.0.0.9')).status).toBe(429);
      expect((await get(app as never, 'fake-new', '10.0.0.10')).status).toBe(200);
    } finally { await app.close(); }
  });
  it('a request with no bearer token is limited by IP only', async () => {
    const app = await boot({ ip: { ttl: 60_000, limit: 2 }, token: { ttl: 60_000, limit: 1 } });
    try {
      expect((await get(app as never, undefined, '10.0.0.5')).status).toBe(200);
      expect((await get(app as never, undefined, '10.0.0.5')).status).toBe(200);
      expect((await get(app as never, undefined, '10.0.0.5')).status).toBe(429);
    } finally { await app.close(); }
  });
});
