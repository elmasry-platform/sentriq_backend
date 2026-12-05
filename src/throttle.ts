import { createHash } from 'crypto';
import { Logger, type ExecutionContext, type OnApplicationShutdown } from '@nestjs/common';
import { ThrottlerStorageService, type ThrottlerModuleOptions, type ThrottlerOptions, type ThrottlerStorage } from '@nestjs/throttler';
import type { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface';

/**
 * Two buckets per request, both must pass:
 * - `ip`: a generous per-IP limit (300/min; a whole office can share one IP), and the only limit for requests with no bearer token;
 * - `token`: a per-session limit (100/min) keyed by a SHA-256 hash of the bearer token, so one busy session cannot exhaust its colleagues' share of an IP.
 * A caller that rotates fake tokens still hits the IP bucket.
 *
 * BE-05: Backed by `DistributedThrottlerStorage`. When `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are configured,
 * counters are shared across serverless / multi-instance deployments through one atomic Redis script per request (see
 * `RATE_LIMIT_SCRIPT`), which increments the counter, gives it an expiry when it has none, and returns the remaining TTL.
 * `INCR` alone creates a counter with no TTL, and such a counter lives forever and blocks that IP or session permanently, so the
 * expiry is set in the same atomic operation that increments the counter and a reply without a positive TTL is treated as a failure.
 *
 * When Redis fails, a request is never passed while a counter may still exist: the counter is deleted and the deletion is verified
 * before the in-memory limiter takes over. The `ip` bucket degrades to the in-memory limiter with a warning, because it is an
 * additional protection layer and availability matters during an outage; the buckets named in `failClosedThrottlers` (the session
 * bucket by default) reject the request instead, because a counter that may survive without an expiry would block that session.
 */
export const THROTTLE_LIMITS = { ip: { ttl: 60_000, limit: 300 }, token: { ttl: 60_000, limit: 100 } };

export const bearerOf = (req: { headers?: Record<string, string | string[] | undefined> }): string | undefined => {
  const h = req.headers?.authorization;
  const v = Array.isArray(h) ? h[0] : h;
  const [scheme, token] = (v ?? '').split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token : undefined;
};
export const tokenTracker = (token: string) => `tok:${createHash('sha256').update(token).digest('hex').slice(0, 32)}`;

/**
 * One atomic round trip: INCR, then PEXPIRE when the counter has no expiry, then return the count and the remaining TTL.
 * The counter is never left without an expiry: if PEXPIRE does not report success the script deletes the counter itself and
 * returns an error instead of a count, so no caller can receive a count for an unexpired counter.
 */
export const RATE_LIMIT_SCRIPT = `local count = redis.call('INCR', KEYS[1])
local pttl = redis.call('PTTL', KEYS[1])
if pttl < 0 then
  if redis.call('PEXPIRE', KEYS[1], ARGV[1]) ~= 1 then
    redis.call('DEL', KEYS[1])
    return redis.error_reply('THROTTLE_NO_TTL')
  end
  pttl = tonumber(ARGV[1])
end
return {count, pttl}`;

const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Connection errors that prove the request never reached Redis, so no counter can have been created. */
const UNREACHABLE_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);
const isUnreachable = (err: unknown): boolean => {
  const cause = (err as { cause?: { code?: unknown } }).cause;
  return typeof cause?.code === 'string' && UNREACHABLE_CODES.has(cause.code);
};

/** A throttle decision that rejects the request: used when a counter may still exist. */
const failClosedRecord = (ttl: number, blockDuration: number): ThrottlerStorageRecord => ({
  totalHits: 1,
  timeToExpire: Math.max(1, Math.ceil(ttl / 1000)),
  isBlocked: true,
  timeToBlockExpire: blockDuration > 0 ? Math.max(1, Math.ceil(blockDuration / 1000)) : 0,
});

export interface DistributedThrottlerStorageOptions {
  redisUrl?: string;
  redisToken?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  keyPrefix?: string;
  /** Buckets that reject the request instead of degrading to the in-memory limiter when Redis fails. */
  failClosedThrottlers?: readonly string[];
}

export class DistributedThrottlerStorage implements ThrottlerStorage, OnApplicationShutdown {
  private readonly localFallback = new ThrottlerStorageService();
  private readonly redisUrl?: string;
  private readonly redisToken?: string;
  private readonly fetchFn?: typeof fetch;
  private readonly timeoutMs: number;
  private readonly keyPrefix: string;
  private readonly failClosedThrottlers: readonly string[];
  private readonly log = new Logger(DistributedThrottlerStorage.name);

  constructor(opts: DistributedThrottlerStorageOptions = {}) {
    const url = (opts.redisUrl ?? process.env.UPSTASH_REDIS_REST_URL ?? '').trim().replace(/\/+$/, '');
    const token = (opts.redisToken ?? process.env.UPSTASH_REDIS_REST_TOKEN ?? '').trim();
    if (url && token) {
      this.redisUrl = url;
      this.redisToken = token;
    }
    this.fetchFn = opts.fetchFn;
    this.timeoutMs = opts.timeoutMs ?? 1500;
    this.keyPrefix = opts.keyPrefix ?? 'sentriq:rl';
    this.failClosedThrottlers = opts.failClosedThrottlers ?? ['token'];
  }

  isDistributed(): boolean {
    return Boolean(this.redisUrl && this.redisToken);
  }

  private getFetch(): typeof fetch {
    return this.fetchFn ?? globalThis.fetch;
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    if (!this.redisUrl || !this.redisToken) {
      return this.localFallback.increment(key, ttl, limit, blockDuration, throttlerName);
    }

    const redisKey = `${this.keyPrefix}:${throttlerName}:${key}`;
    try {
      const { totalHits, pttl } = await this.countHit(redisKey, ttl);
      const isBlocked = totalHits > limit;
      const timeToExpire = Math.max(1, Math.ceil(pttl / 1000));
      const timeToBlockExpire = isBlocked && blockDuration > 0 ? Math.max(1, Math.ceil(blockDuration / 1000)) : 0;
      return { totalHits, timeToExpire, isBlocked, timeToBlockExpire };
    } catch (err) {
      return this.onRedisFailure(redisKey, key, ttl, limit, blockDuration, throttlerName, err);
    }
  }

  /** Counts one hit through the atomic script and refuses any reply that does not prove the counter has an expiry. */
  private async countHit(redisKey: string, ttl: number): Promise<{ totalHits: number; pttl: number }> {
    const [reply] = await this.pipeline([['EVAL', RATE_LIMIT_SCRIPT, '1', redisKey, String(ttl)]]);
    if (reply?.error) throw new Error(`rate-limit script failed: ${reply.error}`);
    const value = reply?.result;
    if (!Array.isArray(value) || value.length !== 2) throw new Error('rate-limit script returned an unexpected reply');
    const totalHits = Number(value[0]);
    const pttl = Number(value[1]);
    if (!Number.isFinite(totalHits) || !Number.isFinite(pttl)) {
      throw new Error('rate-limit script returned a non-numeric count or TTL');
    }
    if (pttl <= 0) throw new Error('rate-limit script left the counter without an expiry');
    return { totalHits, pttl };
  }

  /**
   * Redis failed. A request is never passed while a counter may still exist: the counter is deleted and the deletion verified
   * before the in-memory limiter takes over. A connection that never reached Redis cannot have created a counter at all.
   */
  private async onRedisFailure(
    redisKey: string,
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
    err: unknown,
  ): Promise<ThrottlerStorageRecord> {
    const strict = this.failClosedThrottlers.includes(throttlerName);

    if (isUnreachable(err)) {
      if (strict) {
        this.log.warn(
          `rate-limit bucket ${throttlerName} is rejecting requests: Redis is unreachable (${errText(err)}) and this bucket fails closed`,
        );
        return failClosedRecord(ttl, blockDuration);
      }
      this.log.warn(
        `distributed rate limiting is degraded for ${redisKey}: Redis is unreachable (${errText(err)}); ` +
          'no counter could have been created; using the in-memory limiter',
      );
      return this.localFallback.increment(key, ttl, limit, blockDuration, throttlerName);
    }

    const cleared = await this.removeCounter(redisKey);

    if (strict) {
      this.log.warn(
        `rate-limit bucket ${throttlerName} is rejecting requests: Redis failed (${errText(err)}) and ` +
          `${cleared ? 'the counter was cleared' : 'the counter could not be verified as cleared'}`,
      );
      return failClosedRecord(ttl, blockDuration);
    }

    if (cleared) {
      this.log.warn(
        `distributed rate limiting is degraded for ${redisKey} (${errText(err)}); counter cleared; using the in-memory limiter`,
      );
      return this.localFallback.increment(key, ttl, limit, blockDuration, throttlerName);
    }

    this.log.warn(
      `rate-limit counter ${redisKey} could not be verified as cleared after a Redis failure (${errText(err)}); ` +
        'rejecting the request instead of passing it',
    );
    return failClosedRecord(ttl, blockDuration);
  }

  /** Deletes a counter and reports whether the deletion was verified, never assuming success. */
  private async removeCounter(redisKey: string): Promise<boolean> {
    try {
      const [reply] = await this.pipeline([['DEL', redisKey]]);
      if (reply?.error) {
        this.log.warn(`rate-limit DEL failed for ${redisKey}: ${reply.error}`);
        return false;
      }
      if (typeof reply?.result !== 'number') {
        this.log.warn(`rate-limit DEL returned no deleted-count for ${redisKey}; the deletion is unverified`);
        return false;
      }
      // 0 is a verified absence: the counter was already gone.
      return true;
    } catch (err) {
      this.log.warn(`rate-limit DEL threw for ${redisKey}: ${errText(err)}`);
      return false;
    }
  }

  /** Runs one Redis REST pipeline and refuses any reply that is not a well-formed result per command. */
  private async pipeline(commands: string[][]): Promise<Array<{ result?: unknown; error?: string }>> {
    const res = await this.getFetch()(`${this.redisUrl}/pipeline`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.redisToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(commands),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`pipeline returned HTTP ${res.status}`);
    const data: unknown = await res.json();
    if (!Array.isArray(data) || data.length !== commands.length) {
      throw new Error('pipeline returned an unexpected payload');
    }
    return data as Array<{ result?: unknown; error?: string }>;
  }

  onApplicationShutdown(): void {
    this.localFallback.onApplicationShutdown();
  }
}

export function throttlerDefinitions(l = THROTTLE_LIMITS): ThrottlerOptions[] {
  return [
    { name: 'ip', ttl: l.ip.ttl, limit: l.ip.limit },
    {
      name: 'token',
      ttl: l.token.ttl,
      limit: l.token.limit,
      skipIf: (ctx: ExecutionContext) => !bearerOf(ctx.switchToHttp().getRequest()),
      getTracker: (req: Record<string, unknown>) => tokenTracker(bearerOf(req as never) ?? ''),
    },
  ];
}

export function throttlerOptions(
  l = THROTTLE_LIMITS,
  storage: ThrottlerStorage = new DistributedThrottlerStorage(),
): ThrottlerModuleOptions {
  return {
    storage,
    throttlers: throttlerDefinitions(l),
  };
}
