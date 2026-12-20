# DB Contract Parity, Error Handling & PR #22 Notes

- **Contract Lockstep (`src/db-contract.ts`, `scripts/check-db-contract.sql`, `src/db-contract.spec.ts`)**:
  - `src/db-contract.spec.ts` asserts 1:1 parity between `DB_CONTRACT` keys/args/securityModel/grants and `scripts/check-db-contract.sql`.
  - Static caller check regex `\.(?:rpc|rpcSingle|select)(?:\s*<[^(\n]+>)?\(\s*'([a-z_0-9]+)'` scans `src/**` & `worker/src/**`: **ALWAYS pass literal view/RPC names directly** in `.select('v_...')`, `.rpc('...')`, and `.rpcSingle('...')` (constants alone fail CI).
  - Current `main` holds `real_route_verified.length === 15`, `workerCalls.size === 6`, and `pendingDbObjects() === []` (since PR #15 removed `inspection_reopen` & registered `v_evidence`).
  - PR #22 adds `v_actions` + `v_action_updates` (`202611190001`, `on_test`) and sets 6 PR #45 RPCs (`action_create`/`update`/`comment` at `202612050004`, `dashboard_summary` at `202612050006/0007`, `report_findings`/`report_actions` at `202612050006`) to `status: 'pending'` (no `'present_on_test'` claim).
- **Error Handling Rules (`src/supabase/postgrest.service.ts`)**:
  - `normalizePostgrestError` normalizes PostgREST errors; lock timeout (`55P03`) -> `503 BusyException`; DB call timeout (`504`/`timeout`) -> `504 DatabaseTimeoutException`; `42501`/`401`/`403` -> `403 ForbiddenException`.
  - NEVER mask non-`PostgrestError` exceptions as `502 BadGatewayException` — rethrow real runtime/serialization errors (`F-BE-09` fixed in `ReportsService` & `DashboardService`).
- **PR #22 Fixes (`feat/findings-and-actions`)**:
  - `F-BE-07`: `ActionsController.list` passes `r.authUser?.id`; `ActionsService.myMembershipId` queries `v_memberships` with `id=eq.<userId>`, `workspaceId=eq.<tenantId>`, `status=eq.active` (fail-closed if no `userId`).
  - `F-BE-08`: `src/reports/csv.ts` neutralizes formula injection (`/^(?:[=+\-@\t\r]|[\t\r\n ]+[=+\-@])/`) with `'`.
