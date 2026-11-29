import { createHash } from 'crypto';
import { Inject, Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config/env';

export interface AuthUser {
  id: string;
  email?: string;
}

/**
 * Verifies Supabase access tokens by asking Supabase Auth (`GET /auth/v1/user`).
 * Works for both legacy (HS256) and signing-key (JWKS) projects and keeps
 * token verification at the identity provider boundary. The service-role key
 * is never used; only the public anon key identifies the project.
 */
@Injectable()
export class IdentityService {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  /** Optional short memory of SUCCESSFUL verifications (AUTH_CACHE_TTL_SECONDS, default 0 = off). Keyed by a hash of the token, never the token itself;
   *  never caches a failure; never outlives the token's own exp; at most 1000 entries. In memory of one server instance only. */
  private readonly cache = new Map<string, { user: AuthUser; until: number }>();
  private static readonly CACHE_MAX = 1000;

  private expMs(token: string): number | undefined {
    try {
      const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { exp?: unknown };
      return typeof payload.exp === 'number' ? payload.exp * 1000 : undefined;
    } catch { return undefined; }
  }

  async verifyAccessToken(token: string): Promise<AuthUser> {
    const ttl = (this.config.authCacheSeconds ?? 0) * 1000;
    if (ttl <= 0) return this.verifyRemote(token);
    const key = createHash('sha256').update(token).digest('hex');
    const now = Date.now();
    const hit = this.cache.get(key);
    if (hit && hit.until > now) return { ...hit.user };
    if (hit) this.cache.delete(key);
    const user = await this.verifyRemote(token);
    const exp = this.expMs(token);
    const until = Math.min(now + ttl, exp ?? Infinity);
    if (until > now) {
      if (this.cache.size >= IdentityService.CACHE_MAX) {
        for (const [k, v] of this.cache) if (v.until <= now) this.cache.delete(k);
        if (this.cache.size >= IdentityService.CACHE_MAX) this.cache.delete(this.cache.keys().next().value as string);
      }
      this.cache.set(key, { user: { ...user }, until });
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
        signal: AbortSignal.timeout(5000),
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
