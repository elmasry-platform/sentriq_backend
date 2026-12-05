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
 * counters are shared across serverless / multi-instance deployments via Upstash Redis REST pipeline (`INCR` + `PTTL` + `PEXPIRE`).
 * If Redis is unconfigured or unreachable, `DistributedThrottlerStorage` safely falls back to in-memory `ThrottlerStorageService`
 * without breaking valid requests.
 *
 * Every counter must carry an expiry. `INCR` alone creates a key with no TTL, so a counter whose `PEXPIRE` never lands would
 * live forever and block that IP or session permanently. Every reply in every pipeline is therefore read: a `PEXPIRE` that
 * returns 0 (key gone), returns an error, or never gets a reply is treated as a failure, never ignored. On that failure the
 * counter is deleted and the request is rejected (fail closed) rather than passed, and a warning is logged. A pipeline that
 * fails before its reply is read may still have applied `INCR`, so the counter is deleted before the in-memory limiter takes over.
 */
export const THROTTLE_LIMITS = { ip: { ttl: 60_000, limit: 300 }, token: { ttl: 60_000, limit: 100 } };

export const bearerOf = (req: { headers?: Record<string, string | string[] | undefined> }): string | undefined => {
  const h = req.headers?.authorization;
  const v = Array.isArray(h) ? h[0] : h;
  const [scheme, token] = (v ?? '').split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token : undefined;
};
export const tokenTracker = (token: string) => `tok:${createHash('sha256').update(token).digest('hex').slice(0, 32)}`;

const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** A throttle decision that rejects the request: used when the counter's expiry could not be established. */
const failClosedRecord = (totalHits: number, ttl: number, blockDuration: number): ThrottlerStorageRecord => ({
  totalHits: Math.max(totalHits, 1),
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
      return await this.incrementRedis(redisKey, ttl, limit, blockDuration);
    } catch (err) {
      // The pipeline may have applied INCR before failing (a timeout hides the server's answer), which would leave a counter
      // with no expiry. Remove it before handing the request to the in-memory limiter, which still enforces the limit.
      const removed = await this.removeCounter(redisKey);
      this.log.warn(
        `rate-limit Redis pipeline failed for ${redisKey} (${errText(err)}); ` +
          `${removed ? 'counter removed' : 'counter could not be removed'}; using the in-memory limiter`,
      );
      return this.localFallback.increment(key, ttl, limit, blockDuration, throttlerName);
    }
  }

  private async incrementRedis(
    redisKey: string,
    ttl: number,
    limit: number,
    blockDuration: number,
  ): Promise<ThrottlerStorageRecord> {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const [incrReply, pttlReply] = await this.pipeline([
        ['INCR', redisKey],
        ['PTTL', redisKey],
      ]);
      if (incrReply?.error) throw new Error(`INCR failed: ${incrReply.error}`);
      if (typeof incrReply?.result !== 'number') throw new Error('INCR returned no counter value');
      const totalHits = incrReply.result;

      let pttl = -1;
      if (pttlReply?.error) {
        this.log.warn(`rate-limit PTTL failed for ${redisKey} (${pttlReply.error}); treating the counter as having no expiry`);
      } else if (typeof pttlReply?.result === 'number') {
        pttl = pttlReply.result;
      }

      if (totalHits === 1 || pttl < 0) {
        const expiry = await this.setExpiry(redisKey, ttl);
        if (expiry === 'set') {
          pttl = ttl;
        } else if (expiry === 'missing' && attempt === 1) {
          // The counter disappeared between INCR and PEXPIRE. Nothing is stuck, but this hit was lost, so re-arm once.
          this.log.warn(`rate-limit counter ${redisKey} disappeared before its expiry was set; re-arming it`);
          continue;
        } else {
          // Never leave a counter without an expiry: drop it and fail closed instead of passing the request.
          const removed = await this.removeCounter(redisKey);
          this.log.warn(
            `rate-limit counter ${redisKey} could not be given a TTL (${expiry}); ` +
              `${removed ? 'counter removed' : 'counter could not be removed'}; rejecting the request`,
          );
          return failClosedRecord(totalHits, ttl, blockDuration);
        }
      }

      const isBlocked = totalHits > limit;
      const timeToExpire = Math.max(1, Math.ceil(pttl / 1000));
      const timeToBlockExpire = isBlocked && blockDuration > 0 ? Math.max(1, Math.ceil(blockDuration / 1000)) : 0;

      return { totalHits, timeToExpire, isBlocked, timeToBlockExpire };
    }

    // Both attempts lost their counter before an expiry could be set.
    return failClosedRecord(1, ttl, blockDuration);
  }

  /** Sets the counter's expiry and reports what Redis actually did, instead of assuming it worked. */
  private async setExpiry(redisKey: string, ttl: number): Promise<'set' | 'missing' | 'failed'> {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const [reply] = await this.pipeline([['PEXPIRE', redisKey, String(ttl)]]);
        if (reply?.error) {
          this.log.warn(`rate-limit PEXPIRE failed for ${redisKey} (attempt ${attempt}): ${reply.error}`);
          continue;
        }
        if (reply?.result === 1) return 'set';
        if (reply?.result === 0) return 'missing';
        this.log.warn(`rate-limit PEXPIRE returned an unexpected reply for ${redisKey} (attempt ${attempt})`);
      } catch (err) {
        this.log.warn(`rate-limit PEXPIRE threw for ${redisKey} (attempt ${attempt}): ${errText(err)}`);
      }
    }
    return 'failed';
  }

  private async removeCounter(redisKey: string): Promise<boolean> {
    try {
      const [reply] = await this.pipeline([['DEL', redisKey]]);
      if (reply?.error) {
        this.log.warn(`rate-limit DEL failed for ${redisKey}: ${reply.error}`);
        return false;
      }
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
