// Vercel serverless entry. This is the ONLY platform-specific file: it adapts
// the Nest application (src/) to Vercel's Node runtime.
import 'reflect-metadata';
import express, { Request, Response } from 'express';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { AppModule } from '../src/app.module';
import { enablePortalCors } from '../src/cors';
import { applyHardening } from '../src/hardening';
import { memoizeUntilFailure } from '../src/common/retry-once-ready';

const server = express();
const bootstrap = memoizeUntilFailure(async () => {
  const app = await NestFactory.create(AppModule, new ExpressAdapter(server), {
    logger: ['error', 'warn', 'log'],
    bodyParser: false,
  });
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );
  applyHardening(app);
  enablePortalCors(app);
  await app.init();
});

export default async function handler(req: Request, res: Response) {
  await bootstrap();
  server(req, res);
}
