# Backend Architecture, Auth Cache & Distributed Throttling

- **NestJS Module Graph (`src/app.module.ts`)**:
  - `ConfigModule`, global `ThrottlerGuard` via `ThrottlerModule.forRoot(throttlerOptions())`, `SupabaseAuthGuard`, `PostgrestService`, `StorageService`, plus domain controllers/services for `health`, `capabilities`, `sites` (added in PR #21), `forms`, `inspections`, `reviews` (reopen removed in PR #15), `evidence`, and `schedules`.
  - Pending PR #22 (`feat/findings-and-actions`) adds `FindingsModule` controllers/services, `ActionsModule`, `DashboardService`, and `ReportsService`.
- **Stateless Caller-JWT Boundary**:
  - `SupabaseAuthGuard` (`src/identity/supabase-auth.guard.ts`) validates bearer JWTs against Supabase Auth `/auth/v1/user` via `IdentityService`.
  - `AUTH_CACHE_TTL_MS` defaults to `0` (opt-in only, PR #16); keys use SHA-256 token digests and never cache non-200 auth failures.
  - `PostgrestService` (`src/supabase/postgrest.service.ts`) sends `Accept-Profile: api` and `Content-Profile: api` using caller JWTs; no `service_role` bypass exists in request paths.
- **Distributed Rate Limiting (`src/throttle.ts`)**:
  - `DistributedThrottlerStorage` uses Upstash/Redis when configured, fails closed on uncertain bucket increments (`rate-limit bucket rejected`), and degrades explicitly to in-memory limiting when Redis is unreachable before execution (`src/throttle.redis-concurrency.spec.ts`).
- **DTO & Hardening Pipeline (`src/hardening.ts`)**: Global `ValidationPipe` (`whitelist: true, forbidNonWhitelisted: true, transform: true`), Helmet headers, `x-powered-by` disabled, 100 KB sync/JSON size bounds.
