export interface AppConfig {
  port: number;
  nodeEnv: string;
  supabaseUrl: string;
  supabaseAnonKey: string;
  /** Seconds a VERIFIED token is remembered in memory (0 = off, max 60). Off by default: a signed-out or revoked session would still pass for up to this long. Product default, see docs. */
  authCacheSeconds?: number;
}

export const APP_CONFIG = 'APP_CONFIG';

const SUPABASE_HOST = /^https:\/\/[a-z0-9][a-z0-9-]*\.supabase\.co$/;
const LOCAL_HOST = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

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
  const rawTtl = (env.AUTH_CACHE_TTL_SECONDS ?? '0').trim();
  const authCacheSeconds = /^\d{1,2}$/.test(rawTtl) ? Number(rawTtl) : NaN;
  if (!Number.isInteger(authCacheSeconds) || authCacheSeconds > 60) {
    throw new Error('AUTH_CACHE_TTL_SECONDS must be an integer between 0 and 60 (0 = off)');
  }
  return {
    port,
    nodeEnv: env.NODE_ENV ?? 'development',
    supabaseUrl,
    supabaseAnonKey,
    authCacheSeconds,
  };
}
