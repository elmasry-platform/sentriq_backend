import { createHash } from 'crypto';
import type { ExecutionContext } from '@nestjs/common';
import type { ThrottlerOptions } from '@nestjs/throttler';

/** Two buckets per request, both must pass:
 *  - `ip`: a generous per-IP limit (a whole office can share one IP), and the only limit for requests with no bearer token;
 *  - `token`: a per-session limit keyed by a hash of the bearer token, so one busy session cannot use up its colleagues' share of an IP.
 *  A caller that rotates fake tokens still hits the IP bucket. Counters live in memory of ONE server instance (on Vercel each warm function
 *  instance counts alone), so this limits bursts, it is not a global quota. */
export const THROTTLE_LIMITS = { ip: { ttl: 60_000, limit: 300 }, token: { ttl: 60_000, limit: 100 } };

export const bearerOf = (req: { headers?: Record<string, string | string[] | undefined> }): string | undefined => {
  const h = req.headers?.authorization;
  const v = Array.isArray(h) ? h[0] : h;
  const [scheme, token] = (v ?? '').split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token : undefined;
};
export const tokenTracker = (token: string) => `tok:${createHash('sha256').update(token).digest('hex').slice(0, 32)}`;

export function throttlerOptions(l = THROTTLE_LIMITS): ThrottlerOptions[] {
  return [
    { name: 'ip', ttl: l.ip.ttl, limit: l.ip.limit },
    {
      name: 'token', ttl: l.token.ttl, limit: l.token.limit,
      skipIf: (ctx: ExecutionContext) => !bearerOf(ctx.switchToHttp().getRequest()),
      getTracker: (req: Record<string, unknown>) => tokenTracker(bearerOf(req as never) ?? ''),
    },
  ];
}
