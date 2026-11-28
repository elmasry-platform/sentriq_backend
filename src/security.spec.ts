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
import { StatusFilterPipe } from './schedules/dto';
import { enablePortalCors } from './cors';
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
  it('the schedules status filter accepts one lowercase word only', () => {
    const p = new StatusFilterPipe();
    expect(p.transform(undefined)).toBeUndefined();
    expect(p.transform('overdue')).toBe('overdue');
    for (const bad of [['a', 'b'], 'a,b', 'in.(x)', 'Overdue', 'x'.repeat(31), { a: 1 }]) expect(() => p.transform(bad)).toThrow();
  });

  @Controller('forms') class F { @Get() g() { return { ok: 1 }; } @Put() p() { return { ok: 1 }; } }
  @Module({ controllers: [F] }) class M {}
  let app: NestExpressApplication;
  beforeAll(async () => { app = await NestFactory.create<NestExpressApplication>(M, { logger: false, bodyParser: false }); applyHardening(app); enablePortalCors(app); await app.init(); });
  afterAll(async () => { await app.close(); });
  it('CORS: the portal origin may PUT (preflight), other origins get no allow header, no credentials', async () => {
    const ok = await request(app.getHttpServer()).options('/forms').set('Origin', 'https://x.sentriq-landing.pages.dev').set('Access-Control-Request-Method', 'PUT');
    expect(ok.headers['access-control-allow-methods']).toContain('PUT');
    expect(ok.headers['access-control-allow-origin']).toBe('https://x.sentriq-landing.pages.dev');
    expect(ok.headers['access-control-allow-credentials']).toBeUndefined();
    const evil = await request(app.getHttpServer()).options('/forms').set('Origin', 'https://evil.example').set('Access-Control-Request-Method', 'PUT');
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    const lookalike = await request(app.getHttpServer()).options('/forms').set('Origin', 'https://sentriq-landing.pages.dev.evil.example').set('Access-Control-Request-Method', 'GET');
    expect(lookalike.headers['access-control-allow-origin']).toBeUndefined();
  });
  it('responses are never cacheable', async () => {
    const r = await request(app.getHttpServer()).get('/forms');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['x-powered-by']).toBeUndefined();
  });
});
