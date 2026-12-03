import 'reflect-metadata';
import { Body, Controller, Module, Post } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { applyHardening, SYNC_ROUTE } from './hardening';

@Controller('v1/inspections/sync') class Sync { @Post() p(@Body() b: { s: string }) { return { n: b.s.length }; } }
@Controller('other') class Other { @Post() p(@Body() b: { s: string }) { return { n: b.s.length }; } }
@Module({ controllers: [Sync, Other] }) class M {}

describe('JSON body limits', () => {
  let app: NestExpressApplication;
  // same creation option as src/main.ts and api/index.ts
  beforeAll(async () => { app = await NestFactory.create<NestExpressApplication>(M, { logger: false, bodyParser: false }); applyHardening(app); await app.init(); });
  afterAll(async () => { await app.close(); });
  const post = (path: string, n: number) => request(app.getHttpServer()).post(path).send({ s: 'x'.repeat(n) });
  it('the route constant is the real sync path', () => { expect(SYNC_ROUTE).toBe('/v1/inspections/sync'); });
  it('sync accepts about 800 KB', async () => { const r = await post(SYNC_ROUTE, 800_000); expect(r.status).toBe(201); expect(r.body.n).toBe(800_000); });
  it('sync refuses over 1 MB with 413', async () => { expect((await post(SYNC_ROUTE, 1_100_000)).status).toBe(413); });
  it('every other route is still 413 just over 100 KB (102,400 bytes), and accepts 90 KB', async () => {
    expect((await post('/other', 103_000)).status).toBe(413);
    expect((await post('/other', 90_000)).status).toBe(201);
  });
});
