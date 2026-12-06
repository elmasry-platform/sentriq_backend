import 'reflect-metadata';
import { Controller, Get, Logger, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule, type ThrottlerStorage } from '@nestjs/throttler';
import request from 'supertest';
import { bearerOf, DistributedThrottlerStorage, throttlerOptions, THROTTLE_LIMITS, tokenTracker } from './throttle';
import { applyHardening } from './hardening';

@Controller('t') class T { @Get() g() { return { ok: 1 }; } }
const boot = async (limits: typeof THROTTLE_LIMITS, storage?: ThrottlerStorage) => {
  @Module({ imports: [ThrottlerModule.forRoot(throttlerOptions(limits, storage))], controllers: [T], providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }] }) class M {}
  const mod = await Test.createTestingModule({ imports: [M] }).compile();
  const app = mod.createNestApplication(); applyHardening(app); await app.init(); return app;
};
const get = (app: { getHttpServer: () => never }, tok?: string, ip = '10.0.0.1') => { const r = request(app.getHttpServer()).get('/t').set('X-Forwarded-For', ip); return tok ? r.set('Authorization', `Bearer ${tok}`) : r; };
const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

describe('throttling: per IP and per session (local fallback + distributed Redis store)', () => {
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

  it('BE-05: DistributedThrottlerStorage shares rate-limit counters across separate application instances', async () => {
    const sharedCounters = new Map<string, { count: number; pttl: number }>();
    const fakeRedisFetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
      const cmds = JSON.parse(String(init?.body ?? '[]')) as string[][];
      const results = cmds.map((cmd) => {
        if (cmd[0] === 'EVAL') {
          const key = cmd[3];
          const cur = sharedCounters.get(key) ?? { count: 0, pttl: -1 };
          cur.count += 1;
          if (cur.pttl < 0) cur.pttl = Number(cmd[4]);
          sharedCounters.set(key, cur);
          return { result: [cur.count, cur.pttl] };
        }
        if (cmd[0] === 'DEL') { sharedCounters.delete(cmd[1]); return { result: 1 }; }
        return { result: null };
      });
      return reply(results);
    }) as unknown as typeof fetch;

    const storageInstanceA = new DistributedThrottlerStorage({ redisUrl: 'https://redis.example.upstash.io', redisToken: 'tok-redis', fetchFn: fakeRedisFetch });
    const storageInstanceB = new DistributedThrottlerStorage({ redisUrl: 'https://redis.example.upstash.io', redisToken: 'tok-redis', fetchFn: fakeRedisFetch });
    expect(storageInstanceA.isDistributed()).toBe(true);

    const limits = { ip: { ttl: 60_000, limit: 50 }, token: { ttl: 60_000, limit: 3 } };
    const appA = await boot(limits, storageInstanceA);
    const appB = await boot(limits, storageInstanceB);
    try {
      expect((await get(appA as never, 'shared-tok')).status).toBe(200);
      expect((await get(appA as never, 'shared-tok')).status).toBe(200);
      expect((await get(appB as never, 'shared-tok')).status).toBe(200);
      expect((await get(appB as never, 'shared-tok')).status).toBe(429);
      expect((await get(appA as never, 'shared-tok')).status).toBe(429);
    } finally {
      await appA.close();
      await appB.close();
    }
  });
});

describe('throttling: atomic counter script, failure classification, and no counter is ever erased', () => {
  type EvalMode =
    | 'ok' | 'error-reply' | 'no-ttl' | 'string-count' | 'float-count' | 'null-ttl'
    | 'http-500' | 'malformed' | 'timeout' | 'conn-refused' | 'dns' | 'bad-port'
    | 'aggregate-refused' | 'aggregate-mixed' | 'apply-then-throw';
  type Mode = { eval?: EvalMode };

  // The shapes Node 22 / undici actually throws, captured from real requests.
  const refused = () => Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:6379'), { code: 'ECONNREFUSED', errno: -111, syscall: 'connect' }),
  });
  const dnsFailure = () => Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new Error('getaddrinfo ENOTFOUND redis.invalid'), { code: 'ENOTFOUND', errno: -3008, syscall: 'getaddrinfo' }),
  });
  const badPort = () => Object.assign(new TypeError('fetch failed'), { cause: new Error('bad port') });
  const aggregate = (codes: string[]) => Object.assign(new TypeError('fetch failed'), {
    cause: new AggregateError(codes.map((code) => Object.assign(new Error(`connect ${code}`), { code }))),
  });
  const timeoutError = () => new DOMException('The operation was aborted due to timeout', 'TimeoutError');

  const makeRedisFake = (mode: Mode) => {
    const store = new Map<string, { count: number; pttl: number }>();
    const commands: string[][] = [];
    const state = { sawUnexpired: false };
    const put = (key: string, count: number, pttl: number) => {
      if (pttl <= 0) state.sawUnexpired = true;
      store.set(key, { count, pttl });
    };
    const fetchFn = (async (_url: unknown, init?: RequestInit) => {
      const cmds = JSON.parse(String(init?.body ?? '[]')) as string[][];
      commands.push(...cmds);
      if (cmds[0][0] === 'EVAL') {
        const m = mode.eval ?? 'ok';
        const key = cmds[0][3];
        const ttl = Number(cmds[0][4]);
        if (m === 'conn-refused') throw refused();
        if (m === 'dns') throw dnsFailure();
        if (m === 'bad-port') throw badPort();
        if (m === 'aggregate-refused') throw aggregate(['ECONNREFUSED', 'ECONNREFUSED']);
        if (m === 'aggregate-mixed') throw aggregate(['ECONNREFUSED', 'ETIMEDOUT']);
        if (m === 'timeout') throw timeoutError();
        if (m === 'http-500') return { ok: false, status: 500, json: async () => ({}) } as unknown as Response;
        if (m === 'malformed') return reply({ not: 'a pipeline result' });
        if (m === 'error-reply') return reply([{ error: 'ERR script failed' }]);
        const cur = store.get(key) ?? { count: 0, pttl: -1 };
        const count = cur.count + 1;
        const pttl = cur.pttl < 0 ? ttl : cur.pttl;
        put(key, count, m === 'no-ttl' ? -1 : pttl);
        if (m === 'apply-then-throw') throw timeoutError();
        if (m === 'string-count') return reply([{ result: [String(count), pttl] }]);
        if (m === 'float-count') return reply([{ result: [count + 0.5, pttl] }]);
        if (m === 'null-ttl') return reply([{ result: [count, null] }]);
        return reply([{ result: [count, m === 'no-ttl' ? -1 : pttl] }]);
      }
      if (cmds[0][0] === 'DEL') {
        // Any DEL reaching the endpoint is counted; the tests assert it is never issued on an ambiguous path.
        return reply([{ result: store.delete(cmds[0][1]) ? 1 : 0 }]);
      }
      return reply([{ result: null }]);
    }) as unknown as typeof fetch;
    return {
      fetchFn,
      store,
      state,
      commands,
      evals: () => commands.filter(([c]) => c === 'EVAL').length,
      delCalls: () => commands.filter(([c]) => c === 'DEL').length,
      keysWithoutExpiry: () => [...store.entries()].filter(([, v]) => !(v.pttl > 0)).map(([k]) => k),
    };
  };

  const bootWith = (
    fake: ReturnType<typeof makeRedisFake>,
    limits = { ip: { ttl: 60_000, limit: 50 }, token: { ttl: 60_000, limit: 2 } },
  ) =>
    boot(
      limits,
      new DistributedThrottlerStorage({ redisUrl: 'https://redis.example.upstash.io', redisToken: 'tok-redis', fetchFn: fake.fetchFn }),
    );

  let warnings: string[];
  beforeEach(() => {
    warnings = [];
    jest.spyOn(Logger.prototype, 'warn').mockImplementation((m: unknown) => {
      warnings.push(String(m));
    });
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('counts each request in one atomic round trip and never leaves a counter without an expiry', async () => {
    const fake = makeRedisFake({});
    const app = await bootWith(fake);
    try {
      expect((await get(app as never, 'atomic-tok')).status).toBe(200);
      expect(fake.evals()).toBe(2);
      expect(fake.commands.every(([c]) => c === 'EVAL')).toBe(true);
      expect([...fake.store.values()].every((v) => v.pttl === 60_000)).toBe(true);
      expect(fake.keysWithoutExpiry()).toEqual([]);
      expect(fake.state.sawUnexpired).toBe(false);
      expect(warnings).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it.each([
    ['a count with no TTL', 'no-ttl', 'invalid TTL'],
    ['a string count', 'string-count', 'invalid count'],
    ['a fractional count', 'float-count', 'invalid count'],
    ['a null TTL', 'null-ttl', 'invalid TTL'],
  ] as Array<[string, EvalMode, string]>)('a malformed script reply is rejected, never coerced and never deleted: %s', async (_label, mode, expected) => {
    const fake = makeRedisFake({ eval: mode });
    const app = await bootWith(fake);
    try {
      expect((await get(app as never, 'malformed-tok')).status).toBe(429);
      expect(fake.delCalls()).toBe(0);
      // 'no-ttl' models a server that left the key without an expiry; the client cannot fix that, it must refuse to pass it
      if (mode !== 'no-ttl') expect(fake.keysWithoutExpiry()).toEqual([]);
      expect(warnings.join('\n')).toContain(expected);
      expect(warnings.join('\n')).toContain('the counter is left to expire on its own');
    } finally {
      await app.close();
    }
  });

  it('a connection refused before any command ran degrades BOTH buckets with no cleanup and no rejection', async () => {
    const fake = makeRedisFake({ eval: 'conn-refused' });
    const app = await bootWith(fake);
    try {
      expect((await get(app as never, 'refused-tok')).status).toBe(200);
      expect((await get(app as never, 'refused-tok')).status).toBe(200);
      expect((await get(app as never, 'refused-tok')).status).toBe(429); // the in-memory limiter still enforces the limit
      expect(fake.delCalls()).toBe(0);
      expect(warnings.join('\n')).toContain('Redis was unreachable before any command ran');
      expect(warnings.join('\n')).toContain('using the in-memory limiter for every bucket');
    } finally {
      await app.close();
    }
  });

  it('a DNS failure before any command ran degrades both buckets with no cleanup', async () => {
    const fake = makeRedisFake({ eval: 'dns' });
    const app = await bootWith(fake);
    try {
      expect((await get(app as never, 'dns-tok')).status).toBe(200);
      expect(fake.delCalls()).toBe(0);
      expect(warnings.join('\n')).toContain('unreachable before any command ran');
    } finally {
      await app.close();
    }
  });

  it('a blocked port is a client-side rejection, so no counter is created and no cleanup runs', async () => {
    const fake = makeRedisFake({ eval: 'bad-port' });
    const app = await bootWith(fake);
    try {
      expect((await get(app as never, 'badport-tok')).status).toBe(200);
      expect(fake.delCalls()).toBe(0);
      expect(warnings.join('\n')).toContain('unreachable before any command ran');
    } finally {
      await app.close();
    }
  });

  it('an aggregate of refused connections counts as unreachable, while a mixed aggregate does not', async () => {
    const refusedAll = makeRedisFake({ eval: 'aggregate-refused' });
    const appA = await bootWith(refusedAll);
    try {
      expect((await get(appA as never, 'agg-tok')).status).toBe(200);
      expect(refusedAll.delCalls()).toBe(0);
    } finally {
      await appA.close();
    }
    const mixed = makeRedisFake({ eval: 'aggregate-mixed' });
    const appB = await bootWith(mixed);
    try {
      expect((await get(appB as never, 'agg-mixed-tok')).status).toBe(429);
      expect(mixed.delCalls()).toBe(0);
    } finally {
      await appB.close();
    }
  });

  it('a timeout may have run the command: the request is rejected and the counter is left to expire, not deleted', async () => {
    const fake = makeRedisFake({ eval: 'timeout' });
    const app = await bootWith(fake);
    try {
      expect((await get(app as never, 'timeout-tok')).status).toBe(429);
      expect(fake.delCalls()).toBe(0);
      expect(warnings.join('\n')).toContain('the outcome was uncertain');
    } finally {
      await app.close();
    }
  });

  it('a lost reply after the script ran leaves a counter WITH a TTL that is never deleted', async () => {
    const fake = makeRedisFake({ eval: 'apply-then-throw' });
    const app = await bootWith(fake);
    try {
      expect((await get(app as never, 'lost-reply-tok')).status).toBe(429);
      // the script set the expiry in the same atomic execution as the INCR, so even a lost reply never left an unexpired counter
      expect(fake.state.sawUnexpired).toBe(false);
      expect(fake.keysWithoutExpiry()).toEqual([]);
      expect([...fake.store.values()].every((v) => v.pttl === 60_000)).toBe(true);
      expect(fake.delCalls()).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('a script error reply rejects the request and leaves the counter alone', async () => {
    const fake = makeRedisFake({ eval: 'error-reply' });
    const app = await bootWith(fake);
    try {
      expect((await get(app as never, 'err-tok')).status).toBe(429);
      expect(fake.delCalls()).toBe(0);
      expect(warnings.join('\n')).toContain('rate-limit script failed');
    } finally {
      await app.close();
    }
  });

  it('an HTTP 500 from Redis rejects the request and leaves the counter alone', async () => {
    const fake = makeRedisFake({ eval: 'http-500' });
    const app = await bootWith(fake);
    try {
      expect((await get(app as never, 'http500-tok')).status).toBe(429);
      expect(fake.delCalls()).toBe(0);
      expect(warnings.join('\n')).toContain('pipeline returned HTTP 500');
    } finally {
      await app.close();
    }
  });

  it('a malformed pipeline payload rejects the request and leaves the counter alone', async () => {
    const fake = makeRedisFake({ eval: 'malformed' });
    const app = await bootWith(fake);
    try {
      expect((await get(app as never, 'malformed-payload-tok')).status).toBe(429);
      expect(fake.delCalls()).toBe(0);
      expect(warnings.join('\n')).toContain('unexpected payload');
    } finally {
      await app.close();
    }
  });

  it('the ip bucket is not bypassed either: an ambiguous failure rejects an unauthenticated request', async () => {
    const fake = makeRedisFake({ eval: 'timeout' });
    const app = await bootWith(fake, { ip: { ttl: 60_000, limit: 300 }, token: { ttl: 60_000, limit: 100 } });
    try {
      expect((await get(app as never, undefined, '10.0.0.31')).status).toBe(429);
      expect(fake.delCalls()).toBe(0);
      expect(warnings.join('\n')).toContain('rate-limit bucket ip rejected a request');
    } finally {
      await app.close();
    }
  });

  it('no ambiguous failure on any path ever issues DEL on a shared counter key', async () => {
    const ambiguous: EvalMode[] = ['timeout', 'apply-then-throw', 'http-500', 'malformed', 'error-reply', 'no-ttl', 'string-count', 'null-ttl', 'aggregate-mixed'];
    for (const mode of ambiguous) {
      const fake = makeRedisFake({ eval: mode });
      const app = await bootWith(fake);
      try {
        expect((await get(app as never, `sweep-${mode}`)).status).toBe(429);
        expect(fake.delCalls()).toBe(0);
      } finally {
        await app.close();
      }
    }
  });
});
