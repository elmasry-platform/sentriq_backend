export interface AppConfig {
  port: number;
  nodeEnv: string;
  supabaseUrl: string;
  supabaseAnonKey: string;
  /**
   * Seconds a VERIFIED token is remembered in the short-lived auth cache (0 = off, and 0 is the default: the cache
   * is opt-in. Max 60.) Trade-off when enabled: a revoked or signed-out token stays accepted until the TTL
   * expires (at most the configured value, or the token's own exp if sooner).
   */
  authCacheSeconds?: number;
  /** Optional Upstash Redis REST URL for distributed rate limiting and multi-instance auth caching. */
  upstashRedisRestUrl?: string;
  /** Optional Upstash Redis REST token. */
  upstashRedisRestToken?: string;
}

export const APP_CONFIG = 'APP_CONFIG';
export const DEFAULT_AUTH_CACHE_TTL_SECONDS = 0;

const SUPABASE_HOST = /^https:\/\/[a-z0-9][a-z0-9-]*\.supabase\.co$/;
const LOCAL_HOST = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const REDIS_REST_HOST = /^https:\/\/[a-z0-9.-]+(:\d+)?$|^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

export function validateEnv(env: NodeJS.ProcessEnv): AppConfig {
  const supabaseUrl = (env.SUPABASE_URL ?? '').trim().replace(/\/+$/, '');
  const supabaseAnonKey = (env.SUPABASE_ANON_KEY ?? '').trim();
  if (!SUPABASE_HOST.test(supabaseUrl) && !LOCAL_HOST.test(supabaseUrl)) {
    throw new Error(
      'SUPABASE_URL must look like https://<ref>.supabase.co (or http://localhost for local development)',
    );
  }
  if (supabaseAnonKey.length === 0) {
    throw new Error('SUPABASE_ANON_KEY is required (public anon/publishable key, never the service-role key)');
  }
  const port = Number.parseInt(env.PORT ?? '3000', 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }
  const rawTtl = (env.AUTH_CACHE_TTL_SECONDS ?? String(DEFAULT_AUTH_CACHE_TTL_SECONDS)).trim();
  const authCacheSeconds = /^\d{1,2}$/.test(rawTtl) ? Number(rawTtl) : NaN;
  if (!Number.isInteger(authCacheSeconds) || authCacheSeconds > 60) {
    throw new Error('AUTH_CACHE_TTL_SECONDS must be an integer between 0 and 60 (0 = off)');
  }
  const upstashRedisRestUrl = (env.UPSTASH_REDIS_REST_URL ?? '').trim().replace(/\/+$/, '');
  const upstashRedisRestToken = (env.UPSTASH_REDIS_REST_TOKEN ?? '').trim();
  if (upstashRedisRestUrl && !REDIS_REST_HOST.test(upstashRedisRestUrl)) {
    throw new Error('UPSTASH_REDIS_REST_URL must be a valid https:// URL (or http://localhost for local tests)');
  }
  if ((upstashRedisRestUrl && !upstashRedisRestToken) || (!upstashRedisRestUrl && upstashRedisRestToken)) {
    throw new Error('UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN must be configured together');
  }
  const cfg: AppConfig = {
    port,
    nodeEnv: env.NODE_ENV ?? 'development',
    supabaseUrl,
    supabaseAnonKey,
    authCacheSeconds,
  };
  if (upstashRedisRestUrl && upstashRedisRestToken) {
    cfg.upstashRedisRestUrl = upstashRedisRestUrl;
    cfg.upstashRedisRestToken = upstashRedisRestToken;
  }
  return cfg;
}
