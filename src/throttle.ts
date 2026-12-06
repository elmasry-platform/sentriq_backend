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
 * counters are shared across serverless / multi-instance deployments through one atomic Redis script per bucket per request
 * (see `RATE_LIMIT_SCRIPT`), which increments the counter, gives it an expiry when it has none, and returns the remaining TTL.
 * `INCR` alone creates a counter with no TTL, and such a counter lives forever and blocks that IP or session permanently, so the
 * expiry is set in the same atomic execution that increments the counter and a reply that does not prove a positive TTL is a failure.
 *
 * Failure policy, applied the same way to both buckets:
 * - Redis definitely unreachable before any command ran (connection refused, DNS failure, client-side rejection): no counter can
 *   exist, so both buckets use the in-memory limiter and a warning says distributed protection is degraded.
 * - The command may have run (timeout, HTTP error, error reply, malformed reply): the script guarantees the counter it created has
 *   an expiry, and the counter is deleted with a verified DEL before the in-memory limiter takes over.
 * - The outcome stays uncertain and the counter cannot be verified as gone: the request is rejected, never passed.
 *
 * Operational cost: an authenticated request runs two EVAL calls in sequence (ip bucket, then session bucket) and an
 * unauthenticated one runs a single EVAL. Each call carries the script body (about 300 bytes) and costs one Redis round trip;
 * the script itself is O(1), so the added latency is two round trips and no extra CPU. A deployment that wants one round trip
 * per request would need the buckets combined into one script, which would trade the per-bucket decisions above for it.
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
 * Redis runs a script without interleaving another client's command, so the counter and its expiry are one operation: there is
 * no window in which the counter exists without a TTL. A script is not rolled back when a command inside it fails, so the guard
 * below deletes the counter itself and returns an error instead of a count if PEXPIRE does not report success.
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

/**
 * Failures that prove the request never reached Redis, so no counter can have been created: the connection was refused, the
 * host did not resolve, the network or host was unreachable, or the URL was rejected before sending.
 */
const UNREACHABLE_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EAI_FAIL',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'EADDRNOTAVAIL',
]);
const collectCodes = (err: unknown, depth = 0): string[] => {
  if (!err || typeof err !== 'object' || depth > 4) return [];
  const node = err as { code?: unknown; errno?: unknown; cause?: unknown; errors?: unknown };
  const codes: string[] = [];
  if (typeof node.code === 'string') codes.push(node.code);
  if (typeof node.errno === 'number') {
    for (const [errno, code] of ERRNO_CODES) if (errno === node.errno) codes.push(code);
  }
  if (Array.isArray(node.errors)) for (const sub of node.errors) codes.push(...collectCodes(sub, depth + 1));
  if (node.cause) codes.push(...collectCodes(node.cause, depth + 1));
  return codes;
};
const ERRNO_CODES: Array<[number, string]> = [
  [-111, 'ECONNREFUSED'],
  [-3008, 'ENOTFOUND'],
  [-3001, 'EAI_AGAIN'],
  [-3002, 'EAI_FAIL'],
  [-101, 'ENETUNREACH'],
  [-113, 'EHOSTUNREACH'],
  [-99, 'EADDRNOTAVAIL'],
];

/**
 * True when the failure happened before anything was sent. Everything else, including a timeout, may have executed the
 * command on the server and is handled as such.
 */
const isUnreachable = (err: unknown): boolean => {
  if (!err || typeof err !== 'object') return false;
  const cause = (err as { cause?: unknown }).cause;
  // undici rejects a blocked or malformed port on the client side, before any connection: `TypeError: fetch failed` -> `bad port`.
  if (cause instanceof Error && /bad port|invalid url|invalid port/i.test(cause.message)) return true;
  const codes = collectCodes(err);
  return codes.length > 0 && codes.every((code) => UNREACHABLE_CODES.has(code));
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
}

export class DistributedThrottlerStorage implements ThrottlerStorage, OnApplicationShutdown {
  private readonly localFallback = new ThrottlerStorageService();
  private readonly redisUrl?: string;
  private readonly redisToken?: string;
  private readonly fetchFn?: typeof fetch;
  private readonly timeoutMs: number;
  private readonly keyPrefix: string;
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
    const count: unknown = value[0];
    const pttl: unknown = value[1];
    // No coercion: a string, a float, a null or a missing value is a failed reply, not a number to guess at.
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) {
      throw new Error(`rate-limit script returned an invalid count (${typeof count})`);
    }
    if (typeof pttl !== 'number' || !Number.isInteger(pttl) || pttl <= 0) {
      throw new Error(`rate-limit script returned an invalid TTL (${typeof pttl})`);
    }
    return { totalHits: count, pttl };
  }

  /**
   * Redis failed. The request is never passed while a counter may still exist: the counter is deleted and the deletion verified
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
    if (isUnreachable(err)) {
      this.log.warn(
        `distributed rate limiting is degraded for ${redisKey}: Redis was unreachable before any command ran (${errText(err)}); ` +
          'using the in-memory limiter for every bucket',
      );
      return this.localFallback.increment(key, ttl, limit, blockDuration, throttlerName);
    }

    const cleared = await this.removeCounter(redisKey);

    if (cleared) {
      this.log.warn(
        `distributed rate limiting is degraded for ${redisKey} (${errText(err)}); the counter was cleared; using the in-memory limiter`,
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
      const deleted: unknown = reply?.result;
      if (typeof deleted !== 'number' || !Number.isInteger(deleted) || deleted < 0) {
        this.log.warn(`rate-limit DEL returned no valid deleted-count for ${redisKey}; the deletion is unverified`);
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
