import 'reflect-metadata';
import { Body, Controller, Module, Post } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { applyHardening } from './hardening';

@Controller('t') class C { @Post() p(@Body() b: { s: string }) { return { n: b.s.length }; } }
@Module({ controllers: [C] }) class M {}

describe('JSON body limit', () => {
  let app: NestExpressApplication;
  beforeAll(async () => { app = await NestFactory.create<NestExpressApplication>(M, { logger: false }); applyHardening(app); await app.init(); });
  afterAll(async () => { await app.close(); });
  it('accepts a body of about 800 KB (Express default of 100 KB would refuse it)', async () => {
    const r = await request(app.getHttpServer()).post('/t').send({ s: 'x'.repeat(800_000) });
    expect(r.status).toBe(201); expect(r.body.n).toBe(800_000);
  });
  it('refuses a body over 1 MB with 413', async () => {
    const r = await request(app.getHttpServer()).post('/t').send({ s: 'x'.repeat(1_100_000) });
    expect(r.status).toBe(413);
  });
});
