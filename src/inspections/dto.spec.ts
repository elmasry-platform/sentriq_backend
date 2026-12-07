import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { MAX_SYNC_OPS, SYNC_OP_TYPES, SyncBatchDto } from './dto';
import { InspectionSyncService, toDbOp } from './sync.service';
import { PostgrestService } from '../supabase/postgrest.service';
import { AppModule } from '../app.module';
import { applyHardening } from '../hardening';

const U = '11111111-1111-4111-8111-111111111111', T = '33333333-3333-4333-8333-333333333333', I = '44444444-4444-4444-8444-444444444444';
const op = (o: Record<string, unknown> = {}) => ({ clientOpId: U, type: 'answers', inspectionId: I, payload: {}, ...o });
const check = (ops: unknown[]) => validate(plainToInstance(SyncBatchDto, { tenantId: T, ops }), { whitelist: true, forbidNonWhitelisted: true });

describe('sync DTO (after 067)', () => {
  it('knows the findings op type', () => { expect(SYNC_OP_TYPES).toContain('findings'); });
  const F = '55555555-5555-4555-8555-555555555555';
  const fnd = { id: F, title: 't', priority: 'high' };
  it('accepts a findings op in the DB 067 shape (op, expectedRevision, findings, removeFindingIds, confirmHiddenQuestionIds)', async () => {
    expect(await check([{ clientOpId: U, op: 'findings', inspectionId: I, expectedRevision: 2, findings: [fnd], removeFindingIds: [F], confirmHiddenQuestionIds: ['q1'] }])).toHaveLength(0);
  });
  it('rejects bad findings: no id, empty or long title, bad priority, 11 photoRefs, non-UUID photoRefs, long description, missing findings array', async () => {
    const bad = (f: Record<string, unknown>) => check([{ clientOpId: U, op: 'findings', inspectionId: I, findings: [{ ...fnd, ...f }] }]);
    expect(await bad({ id: 'x' })).not.toHaveLength(0);
    expect(await bad({ title: '' })).not.toHaveLength(0);
    expect(await bad({ title: 'a'.repeat(201) })).not.toHaveLength(0);
    expect(await bad({ priority: 'urgent' })).not.toHaveLength(0);
    expect(await bad({ photoRefs: Array.from({ length: 11 }, (_, idx) => `eeeeeeee-eeee-4eee-8eee-${String(idx).padStart(12, '0')}`) })).not.toHaveLength(0);
    expect(await bad({ photoRefs: [''] })).not.toHaveLength(0);
    expect(await bad({ photoRefs: ['a'.repeat(200), 'b.jpg'] })).not.toHaveLength(0);
    expect(await bad({ photoRefs: ['../../etc/passwd'] })).not.toHaveLength(0);
    expect(await bad({ photoRefs: [U, T] })).toHaveLength(0);
    expect(await bad({ description: 'a'.repeat(4001) })).not.toHaveLength(0);
    expect(await check([{ clientOpId: U, op: 'findings', inspectionId: I }])).not.toHaveLength(0);
  });
  it('limits a findings op to 100 findings and 100 removals (DB limits)', async () => {
    const mk = (n: number) => Array.from({ length: n }, (_, i) => ({ ...fnd, id: `55555555-5555-4555-8555-${String(i).padStart(12, '0')}` }));
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `66666666-6666-4666-8666-${String(i).padStart(12, '0')}`);
    const run = (o: Record<string, unknown>) => check([{ clientOpId: U, op: 'findings', inspectionId: I, findings: [fnd], ...o }]);
    expect(await run({ findings: mk(100) })).toHaveLength(0);
    expect(await run({ findings: mk(101) })).not.toHaveLength(0);
    expect(await run({ removeFindingIds: ids(100) })).toHaveLength(0);
    expect(await run({ removeFindingIds: ids(101) })).not.toHaveLength(0);
  });
  it('accepts deviceNowAtSend (ISO 8601 with Z or offset) on an op, and its absence', async () => {
    expect(await check([op({ deviceNowAtSend: '2026-11-28T00:01:02.345Z' })])).toHaveLength(0);
    expect(await check([op()])).toHaveLength(0);
  });
  it('rejects a bad deviceNowAtSend and an unknown op type', async () => {
    expect(await check([op({ deviceNowAtSend: 'yesterday' })])).not.toHaveLength(0);
    expect(await check([op({ deviceNowAtSend: '2026-11-28T00:01:02' })])).not.toHaveLength(0); // no zone
    expect(await check([op({ deviceNowAtSend: 1796000000000 })])).not.toHaveLength(0); // epoch
    expect(await check([op({ deviceNowAtSend: '2026-11-28T02:01:02+02:00' })])).toHaveLength(0);
    expect(await check([op({ type: 'nope' })])).not.toHaveLength(0);
  });
  it('still rejects unknown fields and more than the max ops', async () => {
    expect(await check([op({ surprise: 1 })])).not.toHaveLength(0);
    expect(await check(Array.from({ length: MAX_SYNC_OPS + 1 }, () => op()))).not.toHaveLength(0);
  });
  it('forwards deviceNowAtSend untouched to inspection_sync (the DB strips it before the hash)', async () => {
    const rpc = jest.fn().mockResolvedValue([{ clientOpId: U, status: 'applied' }]);
    const dto = plainToInstance(SyncBatchDto, { tenantId: T, ops: [op({ type: 'findings', findings: [], deviceNowAtSend: '2026-11-28T00:01:02Z' })] });
    await new InspectionSyncService({ rpc } as unknown as PostgrestService).sync('tok', dto);
    expect(rpc.mock.calls[0][1].p_ops[0]).toMatchObject({ op: 'findings', deviceNowAtSend: '2026-11-28T00:01:02Z' });
  });
});

describe('Title Guard, one rule for the DTO field and payload.title', () => {
  const padded = 'a'.repeat(300) + '  ';
  it('300 chars plus trailing spaces passes at both locations and the DB receives the normalized title (the DTO no longer measures the raw string)', async () => {
    expect(await check([op({ type: 'start', title: padded })])).toHaveLength(0);
    expect(await check([op({ type: 'start', payload: { title: padded } })])).toHaveLength(0);
    const top = plainToInstance(SyncBatchDto, { tenantId: T, ops: [op({ type: 'start', title: padded })] });
    expect(toDbOp(T, top.ops[0]).title).toBe('a'.repeat(300));
    const pay = plainToInstance(SyncBatchDto, { tenantId: T, ops: [op({ type: 'start', payload: { title: padded } })] });
    expect(toDbOp(T, pay.ops[0]).title).toBe('a'.repeat(300));
  });
  it('301 chars give the same refusal at both locations (code title_invalid), from the one shared rule', () => {
    for (const o of [op({ type: 'start', title: 'a'.repeat(301) }), op({ type: 'start', payload: { title: 'a'.repeat(301) } })]) {
      const dto = plainToInstance(SyncBatchDto, { tenantId: T, ops: [o] });
      expect(() => toDbOp(T, dto.ops[0])).toThrow(expect.objectContaining({ response: { code: 'title_invalid', field: 'title', clientOpId: U } }));
    }
  });
  it('a non-string at the top level passes the DTO and is refused by the one shared rule with the same 400 title_invalid as the payload side', async () => {
    expect(await check([op({ type: 'start', title: 5 })])).toHaveLength(0); // no DTO type check: the value reaches toDbOp
    expect(await check([op({ type: 'start', title: 'x' })])).toHaveLength(0);
    for (const v of [5, true, { en: 'x' }, ['x']]) {
      const dto = plainToInstance(SyncBatchDto, { tenantId: T, ops: [op({ type: 'start', title: v })] });
      expect(() => toDbOp(T, dto.ops[0])).toThrow(expect.objectContaining({ response: { code: 'title_invalid', field: 'title', clientOpId: U } }));
    }
    // the type rule holds on any op kind, not only start
    const sub = plainToInstance(SyncBatchDto, { tenantId: T, ops: [op({ type: 'submit', title: 5 })] });
    expect(() => toDbOp(T, sub.ops[0])).toThrow(expect.objectContaining({ response: { code: 'title_invalid', field: 'title', clientOpId: U } }));
  });
});

describe('Title Guard over HTTP (sent to DB (mock))', () => {
  const S = '66666666-6666-4666-8666-666666666666';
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
        const body = JSON.stringify({ results: [{ clientOpId: U, status: 'applied' }] });
        return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(body) } as unknown as Response);
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ message: 'unexpected call' }), text: () => Promise.resolve('{}') } as unknown as Response);
    });
  });
  afterEach(() => jest.restoreAllMocks());

  const send = (o: Record<string, unknown>) => request(app.getHttpServer())
    .post('/v1/inspections/sync')
    .set('Authorization', 'Bearer tok')
    .send({ tenantId: T, ops: [{ clientOpId: U, type: 'start', inspectionId: I, siteId: S, templateId: S, payload: {}, ...o }] });

  it('stores the normalized title: edge whitespace trimmed, format characters kept, same value at both locations (sent to DB (mock))', async () => {
    const padded = 'a'.repeat(300) + '  ';
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ title: padded }, 'a'.repeat(300)],
      [{ payload: { title: padded } }, 'a'.repeat(300)],
      [{ title: '  Draft  ' }, 'Draft'],
      [{ payload: { title: '  Draft  ' } }, 'Draft'],
      // The zero-width space and BOM are format characters: kept, never stripped. The no-break space and the plain
      // space at the edges are trimmed. The visible Draft keeps the title valid.
      [{ title: '\u200b\u00a0Draft\ufeff ' }, '\u200b\u00a0Draft\ufeff'],
      // Arabic text with a leading RLM is stored intact: bidi marks are never stripped.
      [{ title: '\u200fمشروع' }, '\u200fمشروع'],
      [{ payload: { title: 'مشروع\u200f' } }, 'مشروع\u200f'],
      // 151 emoji are 151 code points (PostgreSQL char_length): inside the 300 limit.
      [{ title: '😀'.repeat(151) }, '😀'.repeat(151)],
    ];
    for (const [o, expected] of cases) {
      const res = await send(o);
      expect(res.status).toBe(200);
      expect(sentToDb[0]?.title).toBe(expected);
    }
  });
  it('301 code points (letters, emoji, or a kept format character on top of 300) are refused at both locations; the 400 carries code title_invalid and no DB call happens', async () => {
    for (const o of [{ title: 'a'.repeat(300) + '  ' }, { payload: { title: 'a'.repeat(300) + '  ' } }]) {
      expect((await send(o)).status).toBe(200);
      expect(sentToDb[0]?.title).toBe('a'.repeat(300));
    }
    for (const o of [{ title: 'a'.repeat(301) }, { payload: { title: 'a'.repeat(301) } }, { title: '😀'.repeat(301) }, { title: 'a'.repeat(300) + '\u200f' }]) {
      sentToDb = [];
      const res = await send(o);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('title_invalid');
      expect(sentToDb).toHaveLength(0);
    }
  });
  it('emoji length matrix is symmetric over HTTP: 150, 151, 200 and 300 emoji pass at the top level, in payload and at both (same value); 301 is refused at each; a conflict or a null against a value is refused (sent to DB (mock))', async () => {
    for (const n of [150, 151, 200, 300]) {
      const t = '\u{1F600}'.repeat(n);
      for (const o of [{ title: t }, { payload: { title: t } }, { title: t, payload: { title: t } }]) {
        sentToDb = [];
        const res = await send(o);
        expect(res.status).toBe(200);
        expect(sentToDb[0]?.title).toBe(t);
        expect([...String(sentToDb[0]?.title)]).toHaveLength(n); // code points, the unit PostgreSQL char_length counts
      }
    }
    const over = '\u{1F600}'.repeat(301);
    for (const o of [{ title: over }, { payload: { title: over } }, { title: over, payload: { title: over } }]) {
      sentToDb = [];
      const res = await send(o);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: 'title_invalid' });
      expect(sentToDb).toHaveLength(0);
    }
    const x = '\u{1F600}'.repeat(151);
    const conflicts: Array<[Record<string, unknown>, string]> = [
      [{ title: x, payload: { title: '\u{1F600}'.repeat(150) } }, 'mismatch'],
      [{ title: 'one', payload: { title: 'two' } }, 'mismatch'],
      [{ title: null, payload: { title: x } }, 'mismatch'],
      [{ title: x, payload: { title: null } }, 'mismatch'],
    ];
    for (const [o, reason] of conflicts) {
      sentToDb = [];
      const res = await send(o);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: 'title_invalid', field: 'title', reason });
      expect(sentToDb).toHaveLength(0);
    }
  });
  it('invisible-only titles are refused with reason blank over HTTP too, at both locations, no DB call', async () => {
    for (const o of [{ title: '\u200b\u200b' }, { payload: { title: '\u200b' } }, { title: '\u00a0\ufeff' }, { payload: { title: ' \u2060 ' } }]) {
      sentToDb = [];
      const res = await send(o);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: 'title_invalid', field: 'title', reason: 'blank' });
      expect(sentToDb).toHaveLength(0);
    }
  });
  it('missing and null: what the DB receives (sent to DB (mock)); a null vs a value is refused', async () => {
    expect((await send({})).status).toBe(200);
    expect('title' in (sentToDb[0] ?? {})).toBe(false); // key not sent: template-title fallback
    expect((await send({ title: null })).status).toBe(200);
    expect(sentToDb[0]?.title).toBeNull(); // null sent: template-title fallback
    expect((await send({ payload: { title: null } })).status).toBe(200);
    expect(sentToDb[0]?.title).toBeNull();
    expect((await send({ title: null, payload: { title: null } })).status).toBe(200);
    expect(sentToDb[0]?.title).toBeNull();
    for (const o of [{ title: null, payload: { title: 'from-payload' } }, { title: 'ok', payload: { title: null } }]) {
      sentToDb = [];
      const r = await send(o); // an explicit null against a value: refused, neither side silently ignored
      expect(r.status).toBe(400);
      expect(r.body).toMatchObject({ code: 'title_invalid', field: 'title', reason: 'mismatch' });
      expect(sentToDb).toHaveLength(0);
    }
    const res = await send({ payload: { title: 'a'.repeat(301) } }); // top-level absent: payload.title is validated
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('title_invalid');
  });
  it('both locations carrying a value must agree after normalization; the stored value and the 400 (sent to DB (mock))', async () => {
    expect((await send({ title: 'ok', payload: { title: 'ok' } })).status).toBe(200);
    expect(sentToDb[0]?.title).toBe('ok');
    expect((await send({ title: '  ok  ', payload: { title: 'ok' } })).status).toBe(200); // equal after normalization
    expect(sentToDb[0]?.title).toBe('ok');
    for (const o of [
      { title: 'ok', payload: { title: 'different' } },
      { title: 'ok', payload: { title: 'a'.repeat(301) } },
      { title: 'ok', payload: { title: '   ' } },
    ]) {
      sentToDb = [];
      const res = await send(o);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: 'title_invalid', field: 'title', reason: 'mismatch' });
      expect(sentToDb).toHaveLength(0);
    }
  });
  it('a non-string title at the top level is 400 title_invalid over HTTP too, same shape as the payload side, no DB call', async () => {
    for (const o of [{ title: 5 }, { title: true }, { title: { en: 'x' } }, { payload: { title: 5 } }]) {
      sentToDb = [];
      const res = await send(o);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: 'title_invalid', field: 'title' });
      expect(sentToDb).toHaveLength(0);
    }
  });
});
