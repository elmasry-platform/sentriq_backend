import { ArgumentsHost, Catch, ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { BusyException, SyncCapException } from './supabase/postgrest.service';

/** Adds Retry-After to the 503 busy_retry answer (1 s) and to the 429 sync_log_cap_reached answer (60 s). */
@Catch(BusyException, SyncCapException)
export class BusyFilter implements ExceptionFilter {
  catch(e: BusyException | SyncCapException, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const body = e.getResponse() as { retryAfterSeconds?: number };
    res.setHeader('Retry-After', String(body.retryAfterSeconds ?? 1));
    res.status(e.getStatus()).json(body);
  }
}
