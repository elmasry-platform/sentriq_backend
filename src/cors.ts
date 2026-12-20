import type { INestApplication } from '@nestjs/common';

// Browser portals are served from Cloudflare Pages and call this API cross-origin with bearer tokens. No cookies are used.
// Origins are exact, plus one deliberate exception: an entry written `https://*.<base>` allows that base's single-label
// per-deployment hosts (`https://<hash>.<base>`), which Cloudflare Pages mints for every branch and every deployment.
// Without it a preview or per-deployment URL is dead on arrival: every /v1 call is blocked at the preflight.
// A wildcard never matches the bare base, a deeper subdomain, another domain, or a look-alike.
//  - CORS_ALLOWED_ORIGINS set (staging/preview): a comma list of https origins, exact or `https://*.<base>`; only those are allowed (no apex, no localhost).
//  - APP_ENV=staging with no usable list: NO origin is allowed (fail closed).
//  - CORS_ALLOWED_ORIGINS not set (the production constant): exactly the apex below; localhost:3000 only outside NODE_ENV=production.
// Both are read at request time. A request with no Origin header (not a browser) gets no CORS headers either way. The literal origin "null" is refused.
export const PRODUCTION_ORIGINS: readonly string[] = ['https://sentriq-landing.pages.dev'];
const EXACT_HTTPS_ORIGIN = /^https:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/;
// `https://*.example.com` with no port: the base a per-deployment host hangs off.
const WILDCARD_HTTPS_ORIGIN = /^https:\/\/\*\.([a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+)$/;
// One DNS label, so `https://*.example.com` matches a.example.com and not a.b.example.com.
const SINGLE_LABEL = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

function configuredEntries(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = (env.CORS_ALLOWED_ORIGINS ?? '').trim();
  if (!raw) return [];
  return raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
}

export function configuredOrigins(env: NodeJS.ProcessEnv = process.env): string[] | null {
  const entries = configuredEntries(env);
  if (entries.length === 0) return null;
  return entries.filter((s) => EXACT_HTTPS_ORIGIN.test(s));
}

/** The `https://*.<base>` entries, as base hosts. Empty when the list is unset or carries no wildcard. */
export function configuredWildcardBases(env: NodeJS.ProcessEnv = process.env): string[] {
  return configuredEntries(env)
    .map((s) => WILDCARD_HTTPS_ORIGIN.exec(s)?.[1])
    .filter((base): base is string => Boolean(base));
}

/** A per-deployment host of an allowed base: exactly one label in front of it, https, no port. */
export function matchesWildcardOrigin(origin: string, bases: readonly string[]): boolean {
  for (const base of bases) {
    const prefix = `https://`;
    const suffix = `.${base}`;
    if (!origin.startsWith(prefix) || !origin.endsWith(suffix)) continue;
    const label = origin.slice(prefix.length, origin.length - suffix.length);
    if (SINGLE_LABEL.test(label)) return true;
  }
  return false;
}

export function isAllowedOrigin(origin: string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!origin || origin === 'null') return false;
  const list = configuredOrigins(env);
  if (list !== null) return list.includes(origin) || matchesWildcardOrigin(origin, configuredWildcardBases(env));
  if (env.APP_ENV === 'staging') return false; // fail closed: staging with no (or an empty) list allows no origin
  if (PRODUCTION_ORIGINS.includes(origin)) return true;
  return origin === 'http://localhost:3000' && env.NODE_ENV !== 'production';
}

// The exact request headers the portal sends beyond the CORS-safelisted ones (accept, accept-language, content-type's
// simple values), read off the UI's own client in elmasry-platform/sentriq_ui_prod (lib/sentriq/journey/api.ts):
//   authorization   the bearer token on every call
//   content-type    application/json on every call with a body
//   x-tenant-id     the company the screen is working in (lib/common/tenant.ts reads it; GET /v1/sites and
//                   GET /v1/me/capabilities need it, so without this the browser cannot send a request that works)
//   idempotency-key the client's key on creating platform calls (issueCompanyInvitation), which the API requires
//   if-match        the revision a lifecycle screen read (transitionAction), so a concurrent change is a 409
// Nothing else is listed: a header the portal does not send stays refused at the preflight.
export const ALLOWED_REQUEST_HEADERS: readonly string[] = ['authorization', 'content-type', 'x-tenant-id', 'idempotency-key', 'if-match'];

export function enablePortalCors(app: INestApplication): void {
  app.enableCors({
    origin: (origin, callback) => { callback(null, isAllowedOrigin(origin)); },
    allowedHeaders: [...ALLOWED_REQUEST_HEADERS],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'OPTIONS'], // PUT: PUT /v1/forms/:id (save draft) and PATCH /v1/actions/:id are called from the browser
    // The response headers the portal reads across the origin: the next-page cursor on lists, and the file name the
    // server chose on a CSV export (lib/sentriq/journey/api.ts reads content-disposition). Neither is safelisted.
    exposedHeaders: ['x-next-cursor', 'content-disposition'],
    maxAge: 600,
  });
}
