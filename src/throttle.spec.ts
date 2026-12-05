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

describe('throttling: per IP and per session (local fallback + distributed Redis REST store)', () => {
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

  it('BE-05: DistributedThrottlerStorage shares rate-limit counters across separate application instances via Redis REST pipeline', async () => {
    const sharedCounters = new Map<string, { count: number; pttl: number }>();
    const fakeRedisFetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
      const cmds = JSON.parse(String(init?.body ?? '[]')) as Array<string[]>;
      const results = cmds.map(([cmd, key, arg]) => {
        if (cmd === 'INCR') {
          const cur = sharedCounters.get(key) ?? { count: 0, pttl: -1 };
          cur.count += 1;
          sharedCounters.set(key, cur);
          return { result: cur.count };
        }
        if (cmd === 'PTTL') {
          return { result: sharedCounters.get(key)?.pttl ?? -1 };
        }
        if (cmd === 'PEXPIRE') {
          const cur = sharedCounters.get(key) ?? { count: 1, pttl: -1 };
          cur.pttl = Number(arg);
          sharedCounters.set(key, cur);
          return { result: 1 };
        }
        return { result: null };
      });
      return {
        ok: true,
        status: 200,
        json: async () => results,
      } as unknown as Response;
    }) as unknown as typeof fetch;

    const storageInstanceA = new DistributedThrottlerStorage({
      redisUrl: 'https://redis.example.upstash.io',
      redisToken: 'tok-redis',
      fetchFn: fakeRedisFetch,
    });
    const storageInstanceB = new DistributedThrottlerStorage({
      redisUrl: 'https://redis.example.upstash.io',
      redisToken: 'tok-redis',
      fetchFn: fakeRedisFetch,
    });
    expect(storageInstanceA.isDistributed()).toBe(true);

    const limits = { ip: { ttl: 60_000, limit: 50 }, token: { ttl: 60_000, limit: 3 } };
    const appA = await boot(limits, storageInstanceA);
    const appB = await boot(limits, storageInstanceB);
    try {
      // 2 requests hit instance A, 1 request hits instance B -> total 3 (allowed)
      expect((await get(appA as never, 'shared-tok')).status).toBe(200);
      expect((await get(appA as never, 'shared-tok')).status).toBe(200);
      expect((await get(appB as never, 'shared-tok')).status).toBe(200);
      // 4th request on either instance A or B is rate-limited (429)
      expect((await get(appB as never, 'shared-tok')).status).toBe(429);
      expect((await get(appA as never, 'shared-tok')).status).toBe(429);
    } finally {
      await appA.close();
      await appB.close();
    }
  });

  it('BE-05: DistributedThrottlerStorage safely falls back to local in-memory rate limiting when Redis fails or times out', async () => {
    const failingRedisFetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED')) as unknown as typeof fetch;
    const storage = new DistributedThrottlerStorage({
      redisUrl: 'https://redis.example.upstash.io',
      redisToken: 'tok-redis',
      fetchFn: failingRedisFetch,
    });
    const app = await boot({ ip: { ttl: 60_000, limit: 50 }, token: { ttl: 60_000, limit: 2 } }, storage);
    try {
      expect((await get(app as never, 'fallback-tok')).status).toBe(200);
      expect((await get(app as never, 'fallback-tok')).status).toBe(200);
      expect((await get(app as never, 'fallback-tok')).status).toBe(429);
    } finally {
      await app.close();
    }
  });
});

describe('throttling: every Redis reply is checked and no counter is ever left without an expiry', () => {
  type Mode = {
    pipeline: 'ok' | 'refuse' | 'apply-then-throw';
    pexpire: 'ok' | 'missing-once' | 'missing' | 'error' | 'throw';
    /** which counters the PEXPIRE failure hits: every bucket, or only the per-session one */
    pexpireScope?: 'all' | 'token';
  };
  const TOKEN = 'ttl-token';

  /** A Redis REST stand-in that can fail exactly where the real one can: the whole pipeline, or PEXPIRE alone. */
  const makeRedisFake = (mode: Mode) => {
    const store = new Map<string, { count: number; pttl: number }>();
    const commands: string[][] = [];
    const missingOnceSeen = new Set<string>();
    const fetchFn = (async (_url: unknown, init?: RequestInit) => {
      const cmds = JSON.parse(String(init?.body ?? '[]')) as string[][];
      commands.push(...cmds);
      if (cmds.some(([c]) => c === 'INCR')) {
        if (mode.pipeline === 'refuse') throw new Error('ECONNREFUSED');
        if (mode.pipeline === 'apply-then-throw') {
          // The server applied INCR but the reply never arrived (timeout): a counter with no expiry now exists server-side.
          const [, key] = cmds[0];
          const cur = store.get(key) ?? { count: 0, pttl: -1 };
          cur.count += 1;
          store.set(key, cur);
          throw new Error('redis pipeline timed out');
        }
      }
      const results = cmds.map(([cmd, key, arg]) => {
        if (cmd === 'INCR') {
          const cur = store.get(key) ?? { count: 0, pttl: -1 };
          cur.count += 1;
          store.set(key, cur);
          return { result: cur.count };
        }
        if (cmd === 'PTTL') return { result: store.get(key)?.pttl ?? -1 };
        if (cmd === 'PEXPIRE') {
          const applies = (mode.pexpireScope ?? 'all') === 'all' || key.includes(':token:');
          if (applies) {
            if (mode.pexpire === 'throw') throw new Error('PEXPIRE transport failed');
            if (mode.pexpire === 'error') return { error: 'ERR pexpire failed' };
            if (mode.pexpire === 'missing') return { result: 0 };
            if (mode.pexpire === 'missing-once' && !missingOnceSeen.has(key)) {
              missingOnceSeen.add(key);
              return { result: 0 };
            }
          }
          const cur = store.get(key) ?? { count: 1, pttl: -1 };
          cur.pttl = Number(arg);
          store.set(key, cur);
          return { result: 1 };
        }
        if (cmd === 'DEL') return { result: store.delete(key) ? 1 : 0 };
        return { result: null };
      });
      return { ok: true, status: 200, json: async () => results } as unknown as Response;
    }) as unknown as typeof fetch;
    const tokenKey = () => commands.map(([, k]) => k).find((k) => k.startsWith('sentriq:rl:token:'));
    return {
      fetchFn,
      store,
      commands,
      tokenKey,
      delCalls: () => commands.filter(([c, k]) => c === 'DEL' && k === tokenKey()).length,
      pexpireCalls: () => commands.filter(([c, k]) => c === 'PEXPIRE' && k === tokenKey()).length,
      keysWithoutExpiry: () => [...store.entries()].filter(([, v]) => !(v.pttl > 0)).map(([k]) => k),
    };
  };

  const bootWith = (fake: ReturnType<typeof makeRedisFake>) =>
    boot(
      { ip: { ttl: 60_000, limit: 50 }, token: { ttl: 60_000, limit: 2 } },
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

  it('PEXPIRE returning 0 (the key vanished) is detected: the counter is re-armed with a TTL and never left unexpired', async () => {
    const fake = makeRedisFake({ pipeline: 'ok', pexpire: 'missing-once', pexpireScope: 'token' });
    const app = await bootWith(fake);
    try {
      expect((await get(app as never, TOKEN)).status).toBe(200);
      const tk = fake.tokenKey();
      expect(tk).toBeDefined();
      expect(fake.pexpireCalls()).toBe(2);
      expect(fake.store.get(tk as string)?.pttl).toBe(60_000);
      expect(fake.keysWithoutExpiry()).toEqual([]);
      expect(fake.delCalls()).toBe(0);
      expect(warnings.join('\n')).toContain('disappeared before its expiry was set');
    } finally {
      await app.close();
    }
  });

  it('PEXPIRE returning 0 twice fails closed: the request is rejected and the counter is deleted, so nothing is stuck', async () => {
    const fake = makeRedisFake({ pipeline: 'ok', pexpire: 'missing', pexpireScope: 'token' });
    const app = await bootWith(fake);
    try {
      expect((await get(app as never, TOKEN)).status).toBe(429);
      const tk = fake.tokenKey() as string;
      expect(fake.delCalls()).toBeGreaterThan(0);
      expect(fake.store.has(tk)).toBe(false);
      expect(fake.keysWithoutExpiry()).toEqual([]);
      expect(warnings.join('\n')).toContain('could not be given a TTL');
      const healthy = makeRedisFake({ pipeline: 'ok', pexpire: 'ok' });
      const app2 = await bootWith(healthy);
      try {
        expect((await get(app2 as never, TOKEN)).status).toBe(200);
        expect(healthy.store.get(healthy.tokenKey() as string)?.pttl).toBe(60_000);
      } finally {
        await app2.close();
      }
    } finally {
      await app.close();
    }
  });

  it('PEXPIRE returning an error fails closed and deletes the counter instead of leaving it unexpired', async () => {
    const fake = makeRedisFake({ pipeline: 'ok', pexpire: 'error', pexpireScope: 'token' });
    const app = await bootWith(fake);
    try {
      expect((await get(app as never, TOKEN)).status).toBe(429);
      const tk = fake.tokenKey() as string;
      expect(fake.delCalls()).toBeGreaterThan(0);
      expect(fake.store.has(tk)).toBe(false);
      expect(fake.keysWithoutExpiry()).toEqual([]);
      expect(warnings.join('\n')).toContain('PEXPIRE failed');
      expect(warnings.join('\n')).toContain('could not be given a TTL');
    } finally {
      await app.close();
    }
  });

  it('a PEXPIRE that throws after INCR succeeded fails closed and clears the counter', async () => {
    const fake = makeRedisFake({ pipeline: 'ok', pexpire: 'throw', pexpireScope: 'token' });
    const app = await bootWith(fake);
    try {
      expect((await get(app as never, TOKEN)).status).toBe(429);
      const tk = fake.tokenKey() as string;
      expect(fake.delCalls()).toBeGreaterThan(0);
      expect(fake.store.has(tk)).toBe(false);
      expect(fake.keysWithoutExpiry()).toEqual([]);
      expect(warnings.join('\n')).toContain('PEXPIRE threw');
    } finally {
      await app.close();
    }
  });

  it('the whole pipeline erroring before it applied anything: nothing is left unexpired and the in-memory limiter still blocks', async () => {
    const fake = makeRedisFake({ pipeline: 'refuse', pexpire: 'ok' });
    const app = await bootWith(fake);
    try {
      expect((await get(app as never, TOKEN)).status).toBe(200);
      expect((await get(app as never, TOKEN)).status).toBe(200);
      expect((await get(app as never, TOKEN)).status).toBe(429);
      const tk = fake.tokenKey() as string;
      expect(fake.commands.some(([c, k]) => c === 'DEL' && k === tk)).toBe(true);
      expect(fake.keysWithoutExpiry()).toEqual([]);
      expect(warnings.join('\n')).toContain('Redis pipeline failed');
    } finally {
      await app.close();
    }
  });

  it('the whole pipeline timing out after the server applied INCR: the unexpired counter is deleted, then the in-memory limiter blocks', async () => {
    const fake = makeRedisFake({ pipeline: 'apply-then-throw', pexpire: 'ok' });
    const app = await bootWith(fake);
    try {
      expect((await get(app as never, TOKEN)).status).toBe(200);
      const tk = fake.tokenKey() as string;
      expect(fake.delCalls()).toBeGreaterThan(0);
      expect(fake.store.has(tk)).toBe(false);
      expect(fake.keysWithoutExpiry()).toEqual([]);
      expect((await get(app as never, TOKEN)).status).toBe(200);
      expect((await get(app as never, TOKEN)).status).toBe(429);
      expect(fake.keysWithoutExpiry()).toEqual([]);
      expect(warnings.join('\n')).toContain('Redis pipeline failed');
    } finally {
      await app.close();
    }
  });
});
