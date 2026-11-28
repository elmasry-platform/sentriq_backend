import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Express } from 'express';
import helmet from 'helmet';
import { BusyFilter } from './busy.filter';

/** JSON body limit. Express defaults to 100 KB, which would refuse normal sync batches. 1 MB is the DB's own text limit for p_ops (1,048,576 bytes); the sync service refuses above SYNC_MAX_BYTES (900 KB) before any DB call. */
export const JSON_BODY_LIMIT = '1mb';

// Response hardening shared by the long-running server and the Vercel entry.
export function applyHardening(app: INestApplication): void {
  (app as NestExpressApplication).useBodyParser('json', { limit: JSON_BODY_LIMIT });
  const express = app.getHttpAdapter().getInstance() as Express;
  express.disable('x-powered-by');
  // One proxy hop (Vercel) sits in front: use the client address for rate limits.
  express.set('trust proxy', 1);
  app.use(helmet());
  app.useGlobalFilters(new BusyFilter());
}
