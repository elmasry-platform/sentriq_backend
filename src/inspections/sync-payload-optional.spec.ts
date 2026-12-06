import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { SyncBatchDto } from './dto';
import { AppModule } from '../app.module';
import { applyHardening } from '../hardening';

/**
 * Regression: POST /v1/inspections/sync answered 400 `ops.0.payload must be an object` for every op the UI sends.
 * The UI sends the start op in DE's documented shape (templateId, siteId and title ON the op, no payload at all),
 * and toDbOp already merges `payload ?? {}` under the flat keys, so an absent payload is a valid request.
 * The DTO declared `payload?` optional but validated it unconditionally, which made it required.
 */

const T = '33333333-3333-4333-8333-333333333333';
const U = '11111111-1111-4111-8111-111111111111';
const I = '44444444-4444-4444-8444-444444444444';
const S = '66666666-6666-4666-8666-666666666666';

const check = (ops: unknown[]) => validate(plainToInstance(SyncBatchDto, { tenantId: T, ops }), { whitelist: true, forbidNonWhitelisted: true });
type VErr = { constraints?: Record<string, string>; children?: VErr[] };
const walk = (errs: VErr[]): string[] => errs.flatMap((e) => [...Object.values(e.constraints ?? {}), ...walk(e.children ?? [])]);
const messages = async (ops: unknown[]) => walk((await check(ops)) as unknown as VErr[]);

describe('sync DTO: payload is optional on a non-findings op', () => {
  it('accepts every op the UI sends with no payload key at all', async () => {
    expect(await check([{ clientOpId: U, op: 'start', inspectionId: I, templateId: S, siteId: S, title: 'Daily walk' }])).toHaveLength(0);
    expect(await check([{ clientOpId: U, op: 'answers', inspectionId: I, expectedRevision: 1, answers: [] }])).toHaveLength(0);
    expect(await check([{ clientOpId: U, op: 'attach_evidence', inspectionId: I, expectedRevision: 2 }])).toHaveLength(0);
    expect(await check([{ clientOpId: U, op: 'submit', inspectionId: I, expectedRevision: 3 }])).toHaveLength(0);
  });

  it('accepts an empty object payload as before', async () => {
    expect(await check([{ clientOpId: U, op: 'start', inspectionId: I, templateId: S, siteId: S, payload: {} }])).toHaveLength(0);
  });

  it('still refuses a payload that is present and is not an object', async () => {
    for (const bad of ['{}', 'text', [], 5, true, null]) {
      const msgs = await messages([{ clientOpId: U, op: 'start', inspectionId: I, templateId: S, siteId: S, payload: bad }]);
      expect(msgs).toContain('payload must be an object');
    }
  });
});

describe('sync over HTTP: the start op the UI sends reaches the database', () => {
  const USER = { id: U, email: 'u@example.com' };
  let app: INestApplication;
  let sentToDb: Array<Record<string, unknown>>;
  const authResponse = { ok: true, status: 200, json: () => Promise.resolve(USER) } as unknown as Response;

  beforeAll(async () => {
    process.env.SUPABASE_URL = 'https://ref.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    applyHardening(app);
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });
  afterAll(async () => { await app.close(); });

  beforeEach(() => {
    sentToDb = [];
    jest.spyOn(globalThis, 'fetch').mockImplementation((url: unknown, init?: { body?: string }) => {
      const u = String(url);
      if (u.includes('/auth/v1/user')) return Promise.resolve(authResponse);
      if (u.includes('/rest/v1/rpc/inspection_sync')) {
        sentToDb = (JSON.parse(init?.body ?? '{}') as { p_ops?: Array<Record<string, unknown>> }).p_ops ?? [];
        const body = JSON.stringify({ results: [{ clientOpId: U, status: 'applied', inspectionId: I, revision: 1 }] });
        return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(body) } as unknown as Response);
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ message: 'unexpected call' }), text: () => Promise.resolve('{}') } as unknown as Response);
    });
  });
  afterEach(() => jest.restoreAllMocks());

  const post = (body: Record<string, unknown>) => request(app.getHttpServer()).post('/v1/inspections/sync').set('Authorization', 'Bearer tok').send(body);

  it('a start op with no payload is 200 applied and the DB gets templateId, siteId and title flat', async () => {
    const res = await post({ tenantId: T, ops: [{ clientOpId: U, op: 'start', inspectionId: I, templateId: S, siteId: S, title: 'Daily walk' }] });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ results: [{ clientOpId: U, status: 'applied' }] });
    expect(sentToDb).toHaveLength(1);
    expect(sentToDb[0]).toMatchObject({ clientOpId: U, op: 'start', inspectionId: I, templateId: S, siteId: S, title: 'Daily walk', tenantId: T });
    expect('payload' in (sentToDb[0] ?? {})).toBe(false);
  });

  it('a payload that is not an object is still a 400 before any database call, with the message the UI saw', async () => {
    for (const bad of ['{}', [], 5, null]) {
      sentToDb = [];
      const res = await post({ tenantId: T, ops: [{ clientOpId: U, op: 'start', inspectionId: I, templateId: S, siteId: S, payload: bad }] });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain('ops.0.payload must be an object');
      expect(sentToDb).toHaveLength(0);
    }
  });
});
