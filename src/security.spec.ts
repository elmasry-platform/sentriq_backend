import 'reflect-metadata';
import { Controller, Get, Module, Put } from '@nestjs/common';
import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { SupabaseAuthGuard } from './identity/supabase-auth.guard';
import { HealthController } from './health/health.controller';
import { CapabilitiesController } from './capabilities/capabilities.controller';
import { FormsController } from './forms/forms.controller';
import { InspectionsController } from './inspections/inspections.controller';
import { EvidenceController } from './evidence/evidence.controller';
import { SchedulesController } from './schedules/schedules.controller';
import { ReviewsController } from './reviews/reviews.controller';
import { BoundedIntPipe } from './common/bounded-int.pipe';
import { memoizeUntilFailure } from './common/retry-once-ready';
import { ALLOWED_REQUEST_HEADERS, enablePortalCors } from './cors';
import { applyHardening } from './hardening';

describe('security self-review', () => {
  it('every controller except /health sits behind SupabaseAuthGuard', () => {
    const all = [HealthController, CapabilitiesController, FormsController, InspectionsController, EvidenceController, SchedulesController, ReviewsController];
    for (const c of all) {
      const guards = (Reflect.getMetadata(GUARDS_METADATA, c) ?? []) as unknown[];
      const path = Reflect.getMetadata(PATH_METADATA, c);
      if (path === 'health') expect(guards).not.toContain(SupabaseAuthGuard);
      else expect({ path, guarded: guards.includes(SupabaseAuthGuard) }).toEqual({ path, guarded: true });
    }
  });
  @Controller('forms') class F { @Get() g() { return { ok: 1 }; } @Put() p() { return { ok: 1 }; } }
  @Module({ controllers: [F] }) class M {}
  let app: NestExpressApplication;
  beforeAll(async () => { app = await NestFactory.create<NestExpressApplication>(M, { logger: false, bodyParser: false }); applyHardening(app); enablePortalCors(app); await app.init(); });
  afterAll(async () => { await app.close(); });
  it('CORS: the portal origin may PUT (preflight), other origins get no allow header, no credentials', async () => {
    const ok = await request(app.getHttpServer()).options('/forms').set('Origin', 'https://sentriq-landing.pages.dev').set('Access-Control-Request-Method', 'PUT');
    expect(ok.headers['access-control-allow-methods']).toContain('PUT');
    expect(ok.headers['access-control-allow-origin']).toBe('https://sentriq-landing.pages.dev');
    expect(ok.headers['access-control-allow-credentials']).toBeUndefined();
    const evil = await request(app.getHttpServer()).options('/forms').set('Origin', 'https://evil.example').set('Access-Control-Request-Method', 'PUT');
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    const lookalike = await request(app.getHttpServer()).options('/forms').set('Origin', 'https://sentriq-landing.pages.dev.evil.example').set('Access-Control-Request-Method', 'GET');
    expect(lookalike.headers['access-control-allow-origin']).toBeUndefined();
  });
  it('CORS: the portal may send the tenant, idempotency and revision headers, and nothing else', async () => {
    const pre = () => request(app.getHttpServer()).options('/forms').set('Origin', 'https://sentriq-landing.pages.dev').set('Access-Control-Request-Method', 'GET');
    // The defect this pins: a browser preflight for x-tenant-id used to come back without it, so every tenant-scoped call failed.
    const tenant = await pre().set('Access-Control-Request-Headers', 'authorization,x-tenant-id');
    expect(tenant.status).toBe(204);
    expect(tenant.headers['access-control-allow-origin']).toBe('https://sentriq-landing.pages.dev');
    const allowed = String(tenant.headers['access-control-allow-headers']).split(',').map((h: string) => h.trim().toLowerCase());
    for (const h of ['authorization', 'content-type', 'x-tenant-id', 'idempotency-key', 'if-match']) expect(allowed).toContain(h);
    // Exactly the headers the portal sends: a header it never sends is not offered to it.
    expect(allowed.sort()).toEqual(['authorization', 'content-type', 'idempotency-key', 'if-match', 'x-tenant-id']);
    expect(allowed).not.toContain('x-request-id');
    expect(allowed).not.toContain('*');
    expect(ALLOWED_REQUEST_HEADERS.length).toBe(5);
  });
  it('CORS: the portal can read the CSV file name and the next-page cursor from the response', async () => {
    const pre = await request(app.getHttpServer()).options('/forms').set('Origin', 'https://sentriq-landing.pages.dev').set('Access-Control-Request-Method', 'GET');
    const exposed = String(pre.headers['access-control-expose-headers']).split(',').map((h: string) => h.trim().toLowerCase());
    // Without content-disposition the browser hides the name the server chose and a download falls back to a made-up one.
    expect(exposed).toContain('content-disposition');
    expect(exposed).toContain('x-next-cursor');
  });
  it('responses are never cacheable', async () => {
    const r = await request(app.getHttpServer()).get('/forms');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['x-powered-by']).toBeUndefined();
  });
  it('localhost:3000 is allowed outside production only', async () => {
    const prev = process.env.NODE_ENV;
    const pre = (o: string) => request(app.getHttpServer()).options('/forms').set('Origin', o).set('Access-Control-Request-Method', 'GET');
    try {
      process.env.NODE_ENV = 'development';
      expect((await pre('http://localhost:3000')).headers['access-control-allow-origin']).toBe('http://localhost:3000');
      process.env.NODE_ENV = 'production';
      expect((await pre('http://localhost:3000')).headers['access-control-allow-origin']).toBeUndefined();
      expect((await pre('https://sentriq-landing.pages.dev')).headers['access-control-allow-origin']).toBe('https://sentriq-landing.pages.dev');
      expect((await pre('https://a.sentriq-landing.pages.dev')).headers['access-control-allow-origin']).toBeUndefined();
    } finally { process.env.NODE_ENV = prev; }
  });
  it('staging list (CORS_ALLOWED_ORIGINS): exact origins only; apex, other subdomains, null, localhost, look-alikes, http and bad entries are refused; no credentials header', async () => {
    const prevE = process.env.CORS_ALLOWED_ORIGINS; const prevN = process.env.NODE_ENV;
    const pre = (o: string) => request(app.getHttpServer()).options('/forms').set('Origin', o).set('Access-Control-Request-Method', 'GET');
    try {
      // No wildcard entry here on purpose: an entry written `https://*.<base>` is now a deliberate,
      // single-label allowance (see src/cors.wildcard.spec.ts). What this list still proves is that
      // every malformed entry is ignored and only an exact origin matches. `*.sentriq-landing.pages.dev`
      // has no scheme, so it is one of those malformed entries and grants nothing.
      process.env.CORS_ALLOWED_ORIGINS = 'https://pr-12.sentriq-landing.pages.dev, *.sentriq-landing.pages.dev, http://insecure.example, https://other.example/path';
      for (const nodeEnv of ['production', 'development']) {
        process.env.NODE_ENV = nodeEnv;
        const ok = await pre('https://pr-12.sentriq-landing.pages.dev');
        expect(ok.headers['access-control-allow-origin']).toBe('https://pr-12.sentriq-landing.pages.dev');
        expect(ok.headers['access-control-allow-credentials']).toBeUndefined();
        for (const bad of ['https://sentriq-landing.pages.dev', 'https://pr-13.sentriq-landing.pages.dev', 'https://a.pr-12.sentriq-landing.pages.dev', 'null', 'http://localhost:3000', 'https://pr-12.sentriq-landing.pages.dev.evil.example', 'http://insecure.example', 'https://foo.x.dev', 'https://other.example', 'https://PR-12.sentriq-landing.pages.dev.']) {
          const r = await pre(bad); expect({ bad, allow: r.headers['access-control-allow-origin'], cred: r.headers['access-control-allow-credentials'] }).toEqual({ bad, allow: undefined, cred: undefined });
        }
      }
      process.env.CORS_ALLOWED_ORIGINS = '   ';
      process.env.NODE_ENV = 'production';
      expect((await pre('https://sentriq-landing.pages.dev')).headers['access-control-allow-origin']).toBe('https://sentriq-landing.pages.dev');
      process.env.APP_ENV = 'staging';
      for (const list of ['', '   ', 'http://bad.example, *.x.dev']) { process.env.CORS_ALLOWED_ORIGINS = list; for (const o of ['https://sentriq-landing.pages.dev', 'http://localhost:3000', 'https://pr-12.sentriq-landing.pages.dev']) expect({ list, o, allow: (await pre(o)).headers['access-control-allow-origin'] }).toEqual({ list, o, allow: undefined }); }
      delete process.env.CORS_ALLOWED_ORIGINS; expect((await pre('https://sentriq-landing.pages.dev')).headers['access-control-allow-origin']).toBeUndefined();
    } finally { delete process.env.APP_ENV; if (prevE === undefined) delete process.env.CORS_ALLOWED_ORIGINS; else process.env.CORS_ALLOWED_ORIGINS = prevE; process.env.NODE_ENV = prevN; }
  });
  it('BoundedIntPipe: 1..1,000,000 whole numbers only', () => {
    const p = new BoundedIntPipe();
    expect(p.transform('1')).toBe(1); expect(p.transform('1000000')).toBe(1000000);
    for (const bad of ['0', '1000001', '99999999999', '-1', '1.5', '1e3', ' 2', '', undefined, ['1', '2']]) expect(() => p.transform(bad)).toThrow();
  });
  it('bootstrap memo: success is shared, a failure is forgotten and retried', async () => {
    const init = jest.fn().mockRejectedValueOnce(new Error('cold start')).mockResolvedValue('ok');
    const get = memoizeUntilFailure(init);
    await expect(get()).rejects.toThrow('cold start');
    expect(await get()).toBe('ok'); expect(await get()).toBe('ok');
    expect(init).toHaveBeenCalledTimes(2);
    const parallel = jest.fn().mockResolvedValue(1); const g2 = memoizeUntilFailure(parallel);
    await Promise.all([g2(), g2(), g2()]); expect(parallel).toHaveBeenCalledTimes(1);
  });
});
