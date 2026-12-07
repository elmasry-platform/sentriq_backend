import { createHash } from 'crypto';
import { Inject, Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { APP_CONFIG, AppConfig, DEFAULT_AUTH_CACHE_TTL_SECONDS } from '../config/env';

export interface AuthUser {
  id: string;
  email?: string;
}

/**
 * Verifies Supabase access tokens by asking Supabase Auth (`GET /auth/v1/user`).
 * Works for both legacy (HS256) and signing-key (JWKS) projects and keeps
 * token verification at the identity provider boundary. The service-role key
 * is never used; only the public anon key identifies the project.
 *
 * BE-05 Short-Lived Authentication Caching:
 * - Controlled by `AUTH_CACHE_TTL_SECONDS` (opt-in: 0 = off and is the default; max 60 seconds).
 * - Caches ONLY successful verifications. Failures (401/403/503) are never cached.
 * - Cache lifetime is strictly bounded by `min(now + ttl, token.exp)`.
 * - Cache key is a domain-separated SHA-256 hash (`sentriq:auth:v1:<sha256(token)>`), never the raw token,
 *   and cached entries are bound to the JWT `sub` claim (when present) so cache entries can never collide across users.
 * - Supports optional distributed Upstash Redis REST backing (`upstashRedisRestUrl` / `upstashRedisRestToken`)
 *   with automatic safe fallback to local memory and `verifyRemote` on any cache or Redis failure.
 * - Revocation trade-off when enabled: a revoked or signed-out token can remain accepted for at most `AUTH_CACHE_TTL_SECONDS`.
 */
@Injectable()
export class IdentityService {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  private readonly cache = new Map<string, { user: AuthUser; until: number }>();
  private static readonly CACHE_MAX = 1000;

  private parseJwtClaims(token: string): { expMs?: number; sub?: string } {
    try {
      const part = token.split('.')[1];
      if (!part) return {};
      const payload = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as {
        exp?: unknown;
        sub?: unknown;
      };
      return {
        expMs: typeof payload.exp === 'number' ? payload.exp * 1000 : undefined,
        sub: typeof payload.sub === 'string' && payload.sub.length > 0 ? payload.sub : undefined,
      };
    } catch {
      return {};
    }
  }

  static cacheKeyForToken(token: string): string {
    return `sentriq:auth:v1:${createHash('sha256').update(token).digest('hex')}`;
  }

  invalidateToken(token: string): void {
    this.cache.delete(IdentityService.cacheKeyForToken(token));
  }

  clearCache(): void {
    this.cache.clear();
  }

  private async readDistributedCache(key: string, expectedSub?: string): Promise<AuthUser | undefined> {
    if (!this.config.upstashRedisRestUrl || !this.config.upstashRedisRestToken) return undefined;
    try {
      const res = await fetch(`${this.config.upstashRedisRestUrl}/pipeline`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.config.upstashRedisRestToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify([['GET', key]]),
        signal: AbortSignal.timeout(1000),
      });
      if (!res.ok) return undefined;
      const data = (await res.json()) as Array<{ result?: string | null }>;
      const raw = data?.[0]?.result;
      if (typeof raw !== 'string' || !raw) return undefined;
      const parsed = JSON.parse(raw) as { user?: AuthUser; until?: number };
      if (
        !parsed?.user ||
        typeof parsed.user.id !== 'string' ||
        typeof parsed.until !== 'number' ||
        parsed.until <= Date.now()
      ) {
        return undefined;
      }
      if (expectedSub && parsed.user.id !== expectedSub) return undefined;
      return { ...parsed.user };
    } catch {
      return undefined;
    }
  }

  private async writeDistributedCache(key: string, user: AuthUser, until: number, now: number): Promise<void> {
    if (!this.config.upstashRedisRestUrl || !this.config.upstashRedisRestToken) return;
    const px = Math.max(1, until - now);
    try {
      await fetch(`${this.config.upstashRedisRestUrl}/pipeline`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.config.upstashRedisRestToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify([['SET', key, JSON.stringify({ user, until }), 'PX', String(px)]]),
        signal: AbortSignal.timeout(1000),
      });
    } catch {
      // Safe fallback: ignore Redis cache write errors; verification already succeeded.
    }
  }

  async verifyAccessToken(token: string): Promise<AuthUser> {
    const configuredSeconds =
      this.config.authCacheSeconds !== undefined ? this.config.authCacheSeconds : DEFAULT_AUTH_CACHE_TTL_SECONDS;
    const ttl = configuredSeconds * 1000;
    if (ttl <= 0) return this.verifyRemote(token);

    const key = IdentityService.cacheKeyForToken(token);
    const { expMs, sub } = this.parseJwtClaims(token);
    const now = Date.now();
    if (expMs !== undefined && expMs <= now) {
      this.cache.delete(key);
      return this.verifyRemote(token);
    }

    try {
      const hit = this.cache.get(key);
      if (hit && hit.until > now) {
        if (!sub || hit.user.id === sub) {
          return { ...hit.user };
        }
        this.cache.delete(key);
      } else if (hit) {
        this.cache.delete(key);
      }

      const distributedHit = await this.readDistributedCache(key, sub);
      if (distributedHit) {
        const until = Math.min(now + ttl, expMs ?? Infinity);
        if (until > now) {
          this.cache.set(key, { user: { ...distributedHit }, until });
        }
        return { ...distributedHit };
      }
    } catch {
      // Safe fallback: if local or distributed cache lookup throws unexpectedly, verify directly with Supabase Auth.
    }

    const user = await this.verifyRemote(token);
    // If token carries a JWT sub claim, ensure it matches the verified user ID before caching.
    if (sub && user.id !== sub) {
      return user;
    }

    const until = Math.min(now + ttl, expMs ?? Infinity);
    if (until > now) {
      try {
        if (this.cache.size >= IdentityService.CACHE_MAX) {
          for (const [k, v] of this.cache) if (v.until <= now) this.cache.delete(k);
          if (this.cache.size >= IdentityService.CACHE_MAX) this.cache.delete(this.cache.keys().next().value as string);
        }
        this.cache.set(key, { user: { ...user }, until });
        await this.writeDistributedCache(key, { ...user }, until, now);
      } catch {
        // Safe fallback: never fail a valid request on cache write failure.
      }
    }
    return user;
  }

  private async verifyRemote(token: string): Promise<AuthUser> {
    let res: Response;
    try {
      res = await fetch(`${this.config.supabaseUrl}/auth/v1/user`, {
        headers: {
          apikey: this.config.supabaseAnonKey,
          authorization: `Bearer ${token}`,
        },
        signal: AbortSignal.timeout(2500),
      });
    } catch {
      throw new ServiceUnavailableException('identity_provider_unreachable');
    }
    if (res.status === 401 || res.status === 403) {
      throw new UnauthorizedException('invalid_or_expired_token');
    }
    if (!res.ok) {
      throw new ServiceUnavailableException('identity_provider_error');
    }
    const body = (await res.json()) as { id?: string; email?: string };
    if (!body || typeof body.id !== 'string' || body.id.length === 0) {
      throw new UnauthorizedException('invalid_token_payload');
    }
    return { id: body.id, email: typeof body.email === 'string' ? body.email : undefined };
  }
}
