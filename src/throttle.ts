import { createHash } from 'crypto';
import type { ExecutionContext, OnApplicationShutdown } from '@nestjs/common';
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
 */
export const THROTTLE_LIMITS = { ip: { ttl: 60_000, limit: 300 }, token: { ttl: 60_000, limit: 100 } };

export const bearerOf = (req: { headers?: Record<string, string | string[] | undefined> }): string | undefined => {
  const h = req.headers?.authorization;
  const v = Array.isArray(h) ? h[0] : h;
  const [scheme, token] = (v ?? '').split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token : undefined;
};
export const tokenTracker = (token: string) => `tok:${createHash('sha256').update(token).digest('hex').slice(0, 32)}`;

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
    const fetchImpl = this.getFetch();
    try {
      const res = await fetchImpl(`${this.redisUrl}/pipeline`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.redisToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify([
          ['INCR', redisKey],
          ['PTTL', redisKey],
        ]),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!res.ok) {
        return this.localFallback.increment(key, ttl, limit, blockDuration, throttlerName);
      }
      const data = (await res.json()) as Array<{ result?: number; error?: string }>;
      if (!Array.isArray(data) || data.length < 2 || typeof data[0]?.result !== 'number') {
        return this.localFallback.increment(key, ttl, limit, blockDuration, throttlerName);
      }

      const totalHits = data[0].result;
      let pttl = typeof data[1]?.result === 'number' ? data[1].result : -1;

      if (totalHits === 1 || pttl < 0) {
        pttl = ttl;
        await fetchImpl(`${this.redisUrl}/pipeline`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${this.redisToken}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify([['PEXPIRE', redisKey, String(ttl)]]),
          signal: AbortSignal.timeout(this.timeoutMs),
        }).catch(() => undefined);
      }

      const isBlocked = totalHits > limit;
      const timeToExpire = Math.max(1, Math.ceil(pttl / 1000));
      const timeToBlockExpire = isBlocked && blockDuration > 0 ? Math.max(1, Math.ceil(blockDuration / 1000)) : 0;

      return {
        totalHits,
        timeToExpire,
        isBlocked,
        timeToBlockExpire,
      };
    } catch {
      // Safe fallback: if Redis is unreachable or times out, fall back to in-memory rate limiting without failing valid requests.
      return this.localFallback.increment(key, ttl, limit, blockDuration, throttlerName);
    }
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
