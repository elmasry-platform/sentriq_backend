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

  it('when Redis is unreachable the ip bucket degrades to the in-memory limiter and the session bucket fails closed', async () => {
    const unreachable = (async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); }) as unknown as typeof fetch;
    const storage = new DistributedThrottlerStorage({ redisUrl: 'https://redis.example.upstash.io', redisToken: 'tok-redis', fetchFn: unreachable });
    const app = await boot({ ip: { ttl: 60_000, limit: 2 }, token: { ttl: 60_000, limit: 100 } }, storage);
    try {
      expect((await get(app as never, undefined, '10.0.0.7')).status).toBe(200);
      expect((await get(app as never, undefined, '10.0.0.7')).status).toBe(200);
      expect((await get(app as never, undefined, '10.0.0.7')).status).toBe(429);
      expect((await get(app as never, 'degraded-tok', '10.0.0.8')).status).toBe(429);
    } finally {
      await app.close();
    }
  });
});

describe('throttling: atomic counter script, verified cleanup, and fail-closed decisions', () => {
  type EvalMode = 'ok' | 'error-reply' | 'no-ttl' | 'http-500' | 'timeout' | 'unreachable' | 'malformed';
  type DelMode = 'ok' | 'error-reply' | 'throw' | 'malformed';
  type Mode = { eval?: EvalMode; del?: DelMode };

  /** A Redis REST stand-in that models the script and can fail at every point the real endpoint can. */
  const makeRedisFake = (mode: Mode) => {
    const store = new Map<string, { count: number; pttl: number }>();
    const commands: string[][] = [];
    const fetchFn = (async (_url: unknown, init?: RequestInit) => {
      const cmds = JSON.parse(String(init?.body ?? '[]')) as string[][];
      commands.push(...cmds);
      if (cmds[0][0] === 'EVAL') {
        const m = mode.eval ?? 'ok';
        const key = cmds[0][3];
        if (m === 'unreachable') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
        if (m === 'timeout') throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
        if (m === 'http-500') return { ok: false, status: 500, json: async () => ({}) } as unknown as Response;
        if (m === 'malformed') return reply({ not: 'a pipeline result' });
        if (m === 'error-reply') return reply([{ error: 'ERR script failed' }]);
        const cur = store.get(key) ?? { count: 0, pttl: -1 };
        cur.count += 1;
        if (m === 'no-ttl') { store.set(key, cur); return reply([{ result: [cur.count, -1] }]); }
        if (cur.pttl < 0) cur.pttl = Number(cmds[0][4]);
        store.set(key, cur);
        return reply([{ result: [cur.count, cur.pttl] }]);
      }
      if (cmds[0][0] === 'DEL') {
        const m = mode.del ?? 'ok';
        if (m === 'throw') throw new Error('DEL transport failed');
        if (m === 'error-reply') return reply([{ error: 'ERR del failed' }]);
        if (m === 'malformed') return reply([{ result: null }]);
        const deleted = store.delete(cmds[0][1]);
        return reply([{ result: deleted ? 1 : 0 }]);
      }
      return reply([{ result: null }]);
    }) as unknown as typeof fetch;
    return {
      fetchFn,
      store,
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
      expect(warnings).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('a count returned without a TTL is a failure: the counter is deleted and the session bucket rejects', async () => {
    const fake = makeRedisFake({ eval: 'no-ttl' });
    const app = await bootWith(fake);
    try {
      expect((await get(app as never, 'no-ttl-tok')).status).toBe(429);
      expect(fake.delCalls()).toBeGreaterThan(0);
      expect(fake.keysWithoutExpiry()).toEqual([]);
      expect(warnings.join('\n')).toContain('left the counter without an expiry');
    } finally {
      await app.close();
    }
  });

  it('a script error reply rejects the session bucket and the counter is cleared', async () => {
    const fake = makeRedisFake({ eval: 'error-reply' });
    const app = await bootWith(fake);
    try {
      expect((await get(app as never, 'err-tok')).status).toBe(429);
      expect(fake.delCalls()).toBeGreaterThan(0);
      expect(fake.store.size).toBe(0);
      expect(warnings.join('\n')).toContain('rate-limit script failed');
    } finally {
      await app.close();
    }
  });

  it('an HTTP error from Redis degrades the ip bucket to the in-memory limiter and rejects the session bucket', async () => {
    const fake = makeRedisFake({ eval: 'http-500' });
    const app = await bootWith(fake, { ip: { ttl: 60_000, limit: 2 }, token: { ttl: 60_000, limit: 100 } });
    try {
      expect((await get(app as never, undefined, '10.0.0.11')).status).toBe(200);
      expect((await get(app as never, undefined, '10.0.0.11')).status).toBe(200);
      expect((await get(app as never, undefined, '10.0.0.11')).status).toBe(429);
      expect((await get(app as never, 'http500-tok', '10.0.0.12')).status).toBe(429);
      expect(warnings.join('\n')).toContain('pipeline returned HTTP 500');
      expect(warnings.join('\n')).toContain('distributed rate limiting is degraded');
      expect(fake.keysWithoutExpiry()).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('a timeout is not treated as harmless: the counter is cleared and the session bucket rejects', async () => {
    const fake = makeRedisFake({ eval: 'timeout' });
    const app = await bootWith(fake);
    try {
      expect((await get(app as never, 'timeout-tok')).status).toBe(429);
      expect(fake.delCalls()).toBeGreaterThan(0);
      expect(fake.store.size).toBe(0);
      expect(warnings.join('\n')).toContain('the counter was cleared');
    } finally {
      await app.close();
    }
  });

  it('an unreachable Redis cannot have created a counter, so no cleanup is attempted', async () => {
    const fake = makeRedisFake({ eval: 'unreachable' });
    const app = await bootWith(fake);
    try {
      expect((await get(app as never, 'down-tok')).status).toBe(429);
      expect(fake.delCalls()).toBe(0);
      expect(warnings.join('\n')).toContain('Redis is unreachable');
    } finally {
      await app.close();
    }
  });

  it('a DEL error is not treated as a successful cleanup: the request does not silently pass', async () => {
    const fake = makeRedisFake({ eval: 'timeout', del: 'error-reply' });
    const app = await bootWith(fake);
    try {
      expect((await get(app as never, undefined, '10.0.0.21')).status).toBe(429);
      expect((await get(app as never, undefined, '10.0.0.21')).status).toBe(429);
      expect(warnings.join('\n')).toContain('DEL failed');
      expect(warnings.join('\n')).toContain('could not be verified as cleared');
    } finally {
      await app.close();
    }
  });

  it('a DEL that throws is not treated as a successful cleanup: the request does not silently pass', async () => {
    const fake = makeRedisFake({ eval: 'timeout', del: 'throw' });
    const app = await bootWith(fake);
    try {
      expect((await get(app as never, undefined, '10.0.0.22')).status).toBe(429);
      expect(warnings.join('\n')).toContain('DEL threw');
      expect(warnings.join('\n')).toContain('could not be verified as cleared');
    } finally {
      await app.close();
    }
  });

  it('a malformed DEL reply is not treated as a successful cleanup: the request does not silently pass', async () => {
    const fake = makeRedisFake({ eval: 'timeout', del: 'malformed' });
    const app = await bootWith(fake);
    try {
      expect((await get(app as never, undefined, '10.0.0.23')).status).toBe(429);
      expect(warnings.join('\n')).toContain('no deleted-count');
      expect(warnings.join('\n')).toContain('could not be verified as cleared');
    } finally {
      await app.close();
    }
  });
});
