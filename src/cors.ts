import type { INestApplication } from '@nestjs/common';

// Browser portals are served from Cloudflare Pages and call this API cross-origin with bearer tokens. No cookies are used.
// Only EXACT origins are allowed. No wildcard, no subdomain pattern.
//  - CORS_ALLOWED_ORIGINS set (staging/preview): a comma list of exact https origins; only those are allowed (no apex, no localhost).
//  - APP_ENV=staging with no usable list: NO origin is allowed (fail closed).
//  - CORS_ALLOWED_ORIGINS not set (the production constant): exactly the apex below; localhost:3000 only outside NODE_ENV=production.
// Both are read at request time. A request with no Origin header (not a browser) gets no CORS headers either way. The literal origin "null" is refused.
export const PRODUCTION_ORIGINS: readonly string[] = ['https://sentriq-landing.pages.dev'];
const EXACT_HTTPS_ORIGIN = /^https:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/;

export function configuredOrigins(env: NodeJS.ProcessEnv = process.env): string[] | null {
  const raw = (env.CORS_ALLOWED_ORIGINS ?? '').trim();
  if (!raw) return null;
  return raw.split(',').map((s) => s.trim().toLowerCase()).filter((s) => EXACT_HTTPS_ORIGIN.test(s));
}

export function isAllowedOrigin(origin: string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!origin || origin === 'null') return false;
  const list = configuredOrigins(env);
  if (list !== null) return list.includes(origin);
  if (env.APP_ENV === 'staging') return false; // fail closed: staging with no (or an empty) list allows no origin
  if (PRODUCTION_ORIGINS.includes(origin)) return true;
  return origin === 'http://localhost:3000' && env.NODE_ENV !== 'production';
}

export function enablePortalCors(app: INestApplication): void {
  app.enableCors({
    origin: (origin, callback) => { callback(null, isAllowedOrigin(origin)); },
    allowedHeaders: ['authorization', 'content-type'],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'OPTIONS'], // PUT: PUT /v1/forms/:id (save draft) and PATCH /v1/actions/:id are called from the browser
    exposedHeaders: ['x-next-cursor'],
    maxAge: 600,
  });
}
