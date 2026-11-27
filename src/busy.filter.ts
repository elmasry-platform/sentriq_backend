import { ArgumentsHost, Catch, ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { BusyException } from './supabase/postgrest.service';

/** Adds Retry-After: 1 to the 503 busy_retry answer. */
@Catch(BusyException)
export class BusyFilter implements ExceptionFilter {
  catch(e: BusyException, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    res.setHeader('Retry-After', '1');
    res.status(503).json(e.getResponse());
  }
}
