# Evidence Worker

Status: Non-production implementation complete and verified against local HTTP Supabase Storage and TCP ClamAV (`zINSTREAM`) integration tests (`worker/src/worker-integration.spec.ts`). Live staging/production deployment requires provisioning the runner host, ClamAV daemon, and scoped Vault credentials (`WORKER_DATABASE_URL`, `WORKER_STORAGE_TOKEN`).

What it is: a single-batch, fail-closed worker process. It executes one bounded batch (`limit = 20`, 5-minute deadline), prints structured JSON events to stdout with all sensitive fields scrubbed, and exits with a deterministic status code (`0`, `1`, `2`, or `3`).

## Two-Layer Validation & Malware Scanning Architecture

Every pending evidence object returned by `api.evidence_worker_pending_scans` passes through two distinct, sequential validation layers:

1. **Layer 1 — Magic Bytes & Declared Format Verification (`src/evidence/content-signature.ts`)**:
   - Streams the object from `sentriq-hse-evidence` and verifies that the response ETag matches the database's `objectEtag` and the byte length matches `sizeBytes` (up to `25 MB`).
   - Checks the file header signatures (`JPEG`, `PNG`, or `PDF` only) and verifies that the detected format matches the declared `mimeType`.
   - Any mismatch or unsupported format (e.g., HEIC, renamed executables) is immediately reported as `type_rejected` via `api.evidence_worker_report_scan` without trusting the filename or extension.

2. **Layer 2 — Real Malware Scanning (`worker/src/scanner.ts`)**:
   - Files that pass Layer 1 are streamed in full to the configured malware scanner:
     - **Default (`ClamAvScanner`)**: Speaks the ClamAV `zINSTREAM\0` TCP protocol directly to a local/sidecar `clamd` daemon (`WORKER_CLAMAV_HOST`, default `127.0.0.1`; `WORKER_CLAMAV_PORT`, default `3310`) in 16 KB length-prefixed chunks without writing untrusted files to disk.
     - **External Service (`HttpMalwareScanner`)**: When `WORKER_SCANNER_URL` (and optional `WORKER_SCANNER_TOKEN`) is configured, submits the binary payload over HTTPS and parses the verdict.

### Processing Outcomes & Fail-Closed Contract

| Outcome | Condition | Database RPC Action | Storage Action | Worker Exit / Alert |
|---|---|---|---|---|
| **`clean`** | Layer 1 Magic Bytes match declared MIME **AND** Layer 2 scanner returns `stream: OK` (`clean`). | `api.evidence_worker_report_scan(..., 'clean', sha256, size, detectedMime, objectId, objectEtag)` | Object remains in `sentriq-hse-evidence` available for authorized download. | `typeVerified++`, exit `0` (if no other errors/alerts). |
| **`infected`** | Layer 1 passes, Layer 2 scanner detects malware (`stream: <SIG> FOUND`). | Step 1: `api.evidence_worker_report_scan(..., 'infected', ...)`<br>Step 2: `api.evidence_worker_quarantine` -> `api.evidence_worker_quarantine_done` | Step 2 moves object from `sentriq-hse-evidence` to `sentriq-hse-quarantine` via `POST /storage/v1/object/move`. | `infectedDetected++`, `quarantined++`. If move fails, `quarantine_stuck` alert + exit `1`. |
| **`type_rejected`** | Layer 1 Magic Bytes do not match JPEG/PNG/PDF or do not match declared `mimeType`. | Step 1: `api.evidence_worker_report_scan(..., 'type_rejected', null, ...)`<br>Step 3: `api.evidence_worker_cleanup` -> `api.evidence_worker_cleanup_done` | Step 3 deletes object from `sentriq-hse-evidence` via `DELETE /storage/v1/object/...`. | `typeRejected++`, `deleted++`. |
| **`scanner_error` (Fail Closed)** | Scanner unreachable, TCP connection dropped, timeout, or protocol/internal error. | **No `report_scan` call is made.** Record remains `not_scanned` for retry on next run. | Object remains untouched in `sentriq-hse-evidence` (never downloadable while `not_scanned`). | `scanErrors++`, `errors++`, `alerts` includes `'scanner_failed'` and `'errors'`, exits `1`. |

**Fail-Closed Rule**: A scanner failure or timeout **never** produces a `clean` result.

## Safety & Security Invariants

- **Fixed 6-RPC Allowlist (`worker/src/rpc.ts`)**: Only `evidence_worker_pending_scans`, `evidence_worker_report_scan`, `evidence_worker_quarantine`, `evidence_worker_quarantine_done`, `evidence_worker_cleanup`, and `evidence_worker_cleanup_done` can be called, always with bound parameters (`$1::type`).
- **Role & TLS Enforcement (`worker/src/config.ts`)**: `WORKER_DATABASE_URL` must authenticate as `sentriq_evidence_worker` (or pooler `sentriq_evidence_worker.<project-ref>`). Any `sslmode`, `ssl`, `sslcert`, `sslkey`, or `sslrootcert` query parameters in the URL are refused so `ssl: { rejectUnauthorized: true }` cannot be overridden.
- **Bucket Confinement (`worker/src/storage.ts`)**: Only `sentriq-hse-evidence` and `sentriq-hse-quarantine` are permitted. Path traversal (`..`), leading slashes, and control characters in storage keys are rejected before any HTTP call.
- **Log Scrubbing (`worker/src/log.ts`)**: Only UUIDs, counts, booleans, and short snake_case event codes pass `scrub()`. Storage keys, filenames, SHA-256 hashes, virus signature strings, tokens, and database error messages are replaced with `[omitted]`.
- **Single-Host Run Lock (`worker/src/lock.ts`)**: Prevents overlapping runs on the same host (stale after 15 minutes; exits `3` if held).

## Scheduled Execution & Monitoring

Scheduled execution is not part of this change. The worker still runs one batch per invocation and exits with the
codes below. The host schedule (timer or cron entry) and the monitoring wrapper land in a separate change, after the
worker's runtime environment is decided.

### Exit Codes & Operational Alerts

| Exit Code | Meaning | Required Monitoring Action |
|---|---|---|
| `0` | Batch completed with zero errors and zero alerts. | Normal operation. |
| `1` | Execution failure: config error, DB/Storage error, scanner failure (`scanner_failed`), or stuck quarantine move. | **Critical alert**: page on-call / check ClamAV daemon, DB connectivity, and Storage token expiry. |
| `2` | Operational alert with zero hard errors (`pending_older_than_60_min`, `infected_not_quarantined_over_15_min`, `backlog_may_remain`, `deadline_hit`, `same_file_refused_3_runs`). | **Warning alert**: inspect worker backlog and quarantine queue. |
| `3` | Lock held by an active run on the same host. | Informational; alert only if repeated for >15 minutes. |

## Commands

- Build worker: `npm run worker:build`
- Dry-run once: `npm run worker:once`
- Apply mode once: `WORKER_APPLY=yes npm run worker:once -- --apply`
