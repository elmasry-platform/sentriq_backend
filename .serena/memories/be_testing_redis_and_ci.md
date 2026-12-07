# Backend Testing, Redis Verification & CI Rules (`sentriq_backend`)

- **Full Local Verification Pipeline**:
  1. `npm run lint` (`eslint .`)
  2. `node scripts/check-db-contract.mjs --static` (asserts 1:1 parity between `src/db-contract.ts` & `scripts/check-db-contract.sql`)
  3. `npm test` (requires local `redis-server` running for `src/throttle.redis-concurrency.spec.ts` concurrent Redis tests; runs real HTTP chunked server & ClamAV TCP listener integration tests in `worker/src/worker-integration.spec.ts`; uses mocked Supabase PostgREST/Auth responses elsewhere)
  4. `npm run test:e2e` (`jest --config test/jest-e2e.json`, 12/12 including helmet & IP/token 429 rate-limit thresholds)
  5. `npm run build` (`tsc -p tsconfig.build.json`)
  6. `npm run worker:build` (`tsc -p worker/tsconfig.json`)
- **CI Workflow (`.github/workflows/ci.yml`)**:
  - Installs backend deps -> lint -> static contract -> installs Redis -> runs Jest unit/HTTP/worker suite -> E2E -> builds backend -> installs worker deps -> builds worker.
  - **Verification Boundary**: Passing CI & local tests proves API routing, DTO checks, contract parity, Redis rate-limiting concurrency, and worker TCP/HTTP scanner framing against mocks/local services; live end-to-end execution against hosted Supabase `recovera` requires staging secrets & applied DB migrations.
- **Open Unmerged PRs & Reasons**:
  - PR #17 & PR #19: Owner C1/C2/C3 locks.
  - PR #22: Depends on DB `sentriq` PR #45 applying `202612050004`–`202612050007` first.
  - Legacy PR #10 (`feat/inspections-keyset-split-predicate`): Superseded historical PR remaining from pre-milestone baseline.
