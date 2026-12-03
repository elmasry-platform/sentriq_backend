import type { INestApplication } from '@nestjs/common';
import { json } from 'express';
import type { Express } from 'express';
import helmet from 'helmet';
import { BusyFilter } from './busy.filter';

/** Body limits. Body parsing runs BEFORE auth, so only the sync route gets the big limit; every other route keeps the Express default of 100 KB.
 *  1 MB is the DB's own text limit for p_ops (1,048,576 bytes); the sync service refuses above SYNC_MAX_BYTES (900 KB) before any DB call.
 *  The app must be created with `bodyParser: false` (main.ts and api/index.ts do): these parsers replace Nest's default one. */
export const SYNC_ROUTE = '/v1/inspections/sync';
export const SYNC_BODY_LIMIT = '1mb';
export const DEFAULT_BODY_LIMIT = '100kb';

// Response hardening shared by the long-running server and the Vercel entry.
export function applyHardening(app: INestApplication): void {
  app.use(SYNC_ROUTE, json({ limit: SYNC_BODY_LIMIT }));
  app.use(json({ limit: DEFAULT_BODY_LIMIT }));
  const express = app.getHttpAdapter().getInstance() as Express;
  express.disable('x-powered-by');
  // One proxy hop (Vercel) sits in front: use the client address for rate limits.
  express.set('trust proxy', 1);
  app.use(helmet());
  // Every API answer is per-user data (or a signed link): never let a browser or proxy cache it.
  app.use((_req: unknown, res: { setHeader: (k: string, v: string) => void }, next: () => void) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  app.useGlobalFilters(new BusyFilter());
}
