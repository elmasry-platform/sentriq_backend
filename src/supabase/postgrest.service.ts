import { HttpException, Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config/env';

export class PostgrestError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string | undefined,
    message: string,
    /** PostgREST `hint` (DB 071 puts a human sentence here on some refusals). */
    public readonly hint?: string,
    /** PostgREST `details` (the DB DETAIL text, up to 2000 chars). Never returned raw: only parseQuestionRefs reads it, for the 076 errors. */
    public readonly details?: string,
  ) {
    super(message);
    this.name = 'PostgrestError';
  }
}

/** Lock wait gave up in the database (lock_timeout, SQLSTATE 55P03). The statement did not run, so it is safe to try again. */
export function isLockTimeout(e: unknown): boolean {
  return e instanceof PostgrestError && e.code === '55P03';
}

/** Our own call timeout (see timed()): the database did not answer in DB_CALL_TIMEOUT_MS. For a write the statement may still have been applied. */
export function isDbTimeout(e: unknown): boolean {
  return e instanceof PostgrestError && e.status === 504 && e.code === 'timeout';
}

const TIMEOUT_ERROR_NAMES = new Set(['TimeoutError', 'AbortError']);
const TIMEOUT_ERROR_CODES = new Set([
  'ABORT_ERR',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

const TRANSPORT_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ECONNABORTED',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT',
  'UND_ERR_ABORTED',
  'UND_ERR_DESTROYED',
  'UND_ERR_CLOSED',
  'ERR_NETWORK',
]);

function extractErrorMeta(e: unknown): { name?: string; code?: string; message?: string } {
  if (!e || typeof e !== 'object') return {};
  const obj = e as { name?: unknown; code?: unknown; message?: unknown };
  return {
    name: typeof obj.name === 'string' ? obj.name : undefined,
    code: typeof obj.code === 'string' ? obj.code : undefined,
    message: typeof obj.message === 'string' ? obj.message : undefined,
  };
}

/** True when an error (or its underlying cause) is a fetch/AbortSignal timeout or request abort. */
export function isTimeoutOrAbortError(e: unknown): boolean {
  const top = extractErrorMeta(e);
  const cause = extractErrorMeta((e as { cause?: unknown })?.cause);
  if ((top.name && TIMEOUT_ERROR_NAMES.has(top.name)) || (cause.name && TIMEOUT_ERROR_NAMES.has(cause.name))) {
    return true;
  }
  if ((top.code && TIMEOUT_ERROR_CODES.has(top.code)) || (cause.code && TIMEOUT_ERROR_CODES.has(cause.code))) {
    return true;
  }
  return false;
}

/** True when an error (or its underlying cause) is a known network, DNS, socket, or connection failure. */
export function isTransportError(e: unknown): boolean {
  if (isTimeoutOrAbortError(e)) return false;
  const top = extractErrorMeta(e);
  const cause = extractErrorMeta((e as { cause?: unknown })?.cause);
  if ((top.code && TRANSPORT_ERROR_CODES.has(top.code)) || (cause.code && TRANSPORT_ERROR_CODES.has(cause.code))) {
    return true;
  }
  if (e instanceof TypeError && typeof top.message === 'string' && /^(fetch failed|network error|failed to fetch)\b/i.test(top.message.trim())) {
    return true;
  }
  if (typeof top.message === 'string' && /\b(ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ECONNABORTED|EPIPE|UND_ERR_SOCKET)\b/.test(top.message)) {
    return true;
  }
  if (typeof cause.message === 'string' && /\b(ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ECONNABORTED|EPIPE|UND_ERR_SOCKET)\b/.test(cause.message)) {
    return true;
  }
  return false;
}

/**
 * Normalizes known infrastructure failures (timeouts, aborts, DNS/connection/socket failures) into PostgrestError
 * while leaving HttpExceptions and unrelated programming errors untouched.
 */
export function normalizePostgrestError(e: unknown): unknown {
  if (e instanceof PostgrestError) return e;
  if (isTimeoutOrAbortError(e)) return new PostgrestError(504, 'timeout', 'db_call_timeout');
  if (isTransportError(e)) return new PostgrestError(502, 'transport_error', 'postgrest_transport_error');
  return e;
}

/** 504 database_timeout. outcomeUnknown is true for a write: the caller must re-read before retrying. Same body as the forms routes. */
export class DatabaseTimeoutException extends HttpException {
  constructor(outcomeUnknown: boolean) { super(outcomeUnknown ? { code: 'database_timeout', outcomeUnknown: true } : { code: 'database_timeout' }, 504); }
}

/** 503 busy_retry. Retry-After: 1 is added by BusyFilter. Never used for 40001 or P0409 (real conflicts). */
export class BusyException extends HttpException {
  constructor() { super({ code: 'busy_retry', retryAfterSeconds: 1 }, 503); }
}

/** 429 sync_log_cap_reached: DB 073 draft stops a user who wrote too many sync log rows in an hour (SY001, raised outside the per-op block, the whole call rolled back). Retry later. Retry-After comes from BusyFilter. */
export class SyncCapException extends HttpException {
  constructor() { super({ code: 'sync_log_cap_reached', retryAfterSeconds: 60 }, 429); }
}

/** Each PostgREST attempt gives up after this long. Budget inside the 10 s Vercel limit: identity check 2.5 s + 2 attempts x 3 s + 0.25 s retry wait = 8.75 s. A timeout is a PostgrestError (504, code 'timeout'). For a write the outcome is UNKNOWN: the statement may still have been applied. */
export const DB_CALL_TIMEOUT_MS = 3000;
/** Retries after a lock timeout: at most 1 retry (2 attempts in total), 250 ms apart. Worst case about 2 x 3 s lock wait + 0.25 s = 6.3 s, inside the 10 s default function limit (vercel.json sets no maxDuration). */
/**
 * A read-only RPC that evaluates the whole permission catalogue (api.my_capabilities answers every enabled key, each one
 * through the same resolver the route guard uses) legitimately takes longer than the per-attempt ceiling above: measured
 * at 2.76 s on staging for a company superadmin. At 3 s it lost that race intermittently and answered 504, which the
 * capability envelope turns into "every key denied" and the shell renders as "this workspace is not open to your role".
 * One attempt with a longer ceiling keeps the request inside the 10 s function budget (identity 2.5 s + 6 s) without
 * retrying a call that is only slow, not stuck.
 */
export const CATALOGUE_RPC_TIMEOUT_MS = 6000;
/**
 * A list read that is only slow is not a failed read. Measured on staging 2026-12-18: api.v_inspections answers a
 * 22-row page in 2.4-3.1 s with RLS applied, so it sat exactly on DB_CALL_TIMEOUT_MS and every concurrent page load
 * (the register plus the shell's own calls) lost that race and answered 504 database_timeout, which the register renders
 * as "could not load". Same reasoning as CATALOGUE_RPC_TIMEOUT_MS: one attempt with a longer ceiling, still inside the
 * 10 s function budget (identity 2.5 s + 6 s). Writes keep DB_CALL_TIMEOUT_MS: their outcome is unknown, so a slow
 * write is never waited on for longer.
 */
export const LIST_READ_TIMEOUT_MS = 6000;
export const LOCK_RETRIES = 1;
export const LOCK_RETRY_WAIT_MS = 250;

/**
 * Thin client over Supabase PostgREST. Every call forwards the END USER'S
 * access token, so PostgreSQL row-level security and `auth.uid()` resolve to
 * that user. The backend never elevates: no service-role key, no RLS bypass.
 * The `api` schema is selected per request via the PostgREST profile headers.
 */
@Injectable()
export class PostgrestService {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  private headers(accessToken: string, profile = 'api'): Record<string, string> {
    return {
      apikey: this.config.supabaseAnonKey,
      authorization: `Bearer ${accessToken}`,
      'Accept-Profile': profile,
      'Content-Profile': profile,
    };
  }

  /** `profile` picks the PostgREST schema (Accept-Profile). It defaults to `api`, the schema every other read uses. */
  async select<T>(resource: string, query: Record<string, string>, accessToken: string, profile = 'api', timeoutMs: number = DB_CALL_TIMEOUT_MS): Promise<T> {
    const params = new URLSearchParams(query);
    const res = await this.timed(() => fetch(`${this.config.supabaseUrl}/rest/v1/${resource}?${params.toString()}`, {
      headers: this.headers(accessToken, profile),
      signal: AbortSignal.timeout(timeoutMs),
    }));
    if (!res.ok) {
      throw await this.toError(res);
    }
    try {
      return await this.timed(() => res.json() as Promise<T>);
    } catch (e) {
      if (e instanceof PostgrestError) throw e;
      throw new PostgrestError(502, undefined, 'invalid_response');
    }
  }

  async rpc<T>(fn: string, args: Record<string, unknown>, accessToken: string): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.rpcOnce<T>(fn, args, accessToken);
      } catch (e) {
        // Only a lock timeout is retried. 40001 and P0409 are real conflicts and are never retried.
        if (!isLockTimeout(e) || attempt >= LOCK_RETRIES) throw e;
        await new Promise((r) => setTimeout(r, LOCK_RETRY_WAIT_MS));
      }
    }
  }

  /** One attempt, no lock-timeout retry: for read-only checks that sit in front of another call, so the request time stays bounded. */
  async rpcSingle<T>(fn: string, args: Record<string, unknown>, accessToken: string, timeoutMs: number = DB_CALL_TIMEOUT_MS): Promise<T> {
    return this.rpcOnce<T>(fn, args, accessToken, timeoutMs);
  }

  private async rpcOnce<T>(fn: string, args: Record<string, unknown>, accessToken: string, timeoutMs: number = DB_CALL_TIMEOUT_MS): Promise<T> {
    const res = await this.timed(() => fetch(`${this.config.supabaseUrl}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: { ...this.headers(accessToken), 'content-type': 'application/json' },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(timeoutMs),
    }));
    if (!res.ok) {
      throw await this.toError(res);
    }
    const text = await this.timed(() => res.text());
    return this.parseRpcBody<T>(text);
  }

  /**
   * A void function answers 204 (or 200) with an empty body: that is null, not an error. Any other body must be JSON;
   * a body that is not JSON is a PostgrestError(502, 'invalid_response'), which every service maps to 502 database_error.
   */
  private parseRpcBody<T>(text: string): T {
    if (text.trim() === '') return null as T;
    try { return JSON.parse(text) as T; } catch { throw new PostgrestError(502, undefined, 'invalid_response'); }
  }

  /** Turns an abort/timeout of the fetch into a PostgrestError(504, 'timeout') and known transport failures into PostgrestError(502, 'transport_error'). */
  private async timed<R>(call: () => Promise<R>): Promise<R> {
    try {
      return await call();
    } catch (e) {
      throw normalizePostgrestError(e);
    }
  }

  private async toError(res: Response): Promise<PostgrestError> {
    let code: string | undefined;
    let message = `postgrest_http_${res.status}`;
    let hint: string | undefined;
    let details: string | undefined;
    try {
      const body = (await res.json()) as { code?: string; message?: string; hint?: string; details?: unknown };
      code = body.code;
      if (typeof body.message === 'string') {
        message = body.message;
      }
      if (typeof body.hint === 'string' && body.hint.trim()) hint = body.hint.trim().slice(0, 300);
      if (typeof body.details === 'string' && body.details.trim()) details = body.details.slice(0, 2000);
    } catch {
      // keep defaults
    }
    return new PostgrestError(res.status, code, message, hint, details);
  }
}
