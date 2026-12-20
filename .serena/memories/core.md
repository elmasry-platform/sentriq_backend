# SENTRIQ Production Backend (`elmasry-platform/sentriq_backend`) — Core Memory

- **Repository**: `elmasry-platform/sentriq_backend` — NestJS REST API (`src/`) + isolated Evidence Scanner Worker (`worker/`).
- **Deployment Behavior**: Has NO automatic deployment workflow or webhook on `main` (safe for Owner-unblocked merges once exact-HEAD CI is green).
- **Shared Cross-Repo Memory**: `../.serena/memories/core.md` (covers DB `sentriq` + Production UI `sentriq_ui_prod` + Owner locks A1/B1/C1-C3).

## Focused Memories
- `mem:be_architecture_and_guards` — Module layout, caller-JWT `PostgrestService`, opt-in SHA-256 auth cache (`0` default), Redis/in-memory `DistributedThrottlerStorage`.
- `mem:be_db_contract_and_errors` — `src/db-contract.ts` & `scripts/check-db-contract.sql` 1:1 parity, literal call detection regex, `PostgrestError` vs programmer bug error handling, CSV injection defense, PR #22 pending DB PR #45 dependency.
- `mem:be_evidence_and_worker` — Evidence upload lifecycle, batched `v_evidence` verification for finding `photoRefs`, Layer 1 magic bytes + Layer 2 ClamAV / bounded-stream `HttpMalwareScanner`, Owner locks C1/C2/C3 (PRs #17 & #19).
- `mem:be_testing_redis_and_ci` — Lint, static contract, Jest + Redis concurrency + HTTP pipeline + worker TCP/HTTP integration + E2E verification commands and CI rules.
