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

  private headers(accessToken: string): Record<string, string> {
    return {
      apikey: this.config.supabaseAnonKey,
      authorization: `Bearer ${accessToken}`,
      'Accept-Profile': 'api',
      'Content-Profile': 'api',
    };
  }

  async select<T>(resource: string, query: Record<string, string>, accessToken: string): Promise<T> {
    const params = new URLSearchParams(query);
    const res = await this.timed(() => fetch(`${this.config.supabaseUrl}/rest/v1/${resource}?${params.toString()}`, {
      headers: this.headers(accessToken),
      signal: AbortSignal.timeout(DB_CALL_TIMEOUT_MS),
    }));
    if (!res.ok) {
      throw await this.toError(res);
    }
    return (await res.json()) as T;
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
  async rpcSingle<T>(fn: string, args: Record<string, unknown>, accessToken: string): Promise<T> {
    return this.rpcOnce<T>(fn, args, accessToken);
  }

  private async rpcOnce<T>(fn: string, args: Record<string, unknown>, accessToken: string): Promise<T> {
    const res = await this.timed(() => fetch(`${this.config.supabaseUrl}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: { ...this.headers(accessToken), 'content-type': 'application/json' },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(DB_CALL_TIMEOUT_MS),
    }));
    if (!res.ok) {
      throw await this.toError(res);
    }
    return this.parseRpcBody<T>(await res.text());
  }

  /**
   * A void function answers 204 (or 200) with an empty body: that is null, not an error. Any other body must be JSON;
   * a body that is not JSON is a PostgrestError(502, 'invalid_response'), which every service maps to 502 database_error.
   */
  private parseRpcBody<T>(text: string): T {
    if (text.trim() === '') return null as T;
    try { return JSON.parse(text) as T; } catch { throw new PostgrestError(502, undefined, 'invalid_response'); }
  }

  /** Turns an abort/timeout of the fetch into a PostgrestError(504, 'timeout'). Other fetch errors are left as they are. */
  private async timed(call: () => Promise<Response>): Promise<Response> {
    try {
      return await call();
    } catch (e) {
      const name = (e as { name?: string })?.name;
      if (name === 'TimeoutError' || name === 'AbortError') throw new PostgrestError(504, 'timeout', 'db_call_timeout');
      throw e;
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
