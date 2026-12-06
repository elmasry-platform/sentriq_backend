# Evidence Worker

Status: the worker is not deployed and has never run. What is tested here runs against an in-process fake of the Supabase Storage HTTP API and an in-process ClamAV `zINSTREAM` listener (`worker/src/worker-integration.spec.ts`). Nothing in this repository has been run against the real Supabase project, a real `clamd`, or a real database: those paths are unverified, and the worker's database login does not exist yet (see `worker/IDENTITY.md`).

What it is: a single-batch, fail-closed worker process. It executes one bounded batch (`limit = 20`, 5-minute deadline), prints structured JSON events to stdout with all sensitive fields scrubbed, and exits with a deterministic status code (`0`, `1`, `2`, or `3`).

## Two-Layer Validation & Malware Scanning Architecture

Every pending evidence object returned by `api.evidence_worker_pending_scans` passes through two distinct, sequential validation layers:

1. **Layer 1 — Magic Bytes & Declared Format Verification (`src/evidence/content-signature.ts`)**:
   - Streams the object from `sentriq-hse-evidence` and verifies that the response ETag matches the database's `objectEtag` and the byte length matches `sizeBytes` (up to `25 MB`).
   - Checks the file header signatures (`JPEG`, `PNG`, or `PDF` only) and verifies that the detected format matches the declared `mimeType`.
   - Any mismatch or unsupported format (e.g., HEIC, renamed executables) is reported as `type_rejected` via `api.evidence_worker_report_scan`.
   - **A header check is not a malware scan.** It says nothing about the rest of the file, and it must never be described as proving a file virus-free.

2. **Layer 2 — Real Malware Scanning (`worker/src/scanner.ts`)** — mandatory:
   - Files that pass Layer 1 are streamed in full to the configured scanner:
     - **ClamAV (`ClamAvScanner`)**: speaks the ClamAV `zINSTREAM\0` TCP protocol directly to a `clamd` daemon (`WORKER_CLAMAV_HOST`, `WORKER_CLAMAV_PORT`, default port `3310`) in 16 KB length-prefixed chunks, without writing untrusted files to disk.
     - **External service (`HttpMalwareScanner`)**: when `WORKER_SCANNER_URL` is set, POSTs the binary payload over HTTPS with `Authorization: Bearer $WORKER_SCANNER_TOKEN` and parses the verdict.
   - **There is no default endpoint and no "no scanner" path.** `loadConfig` refuses to start without a scanner, `createScanner` refuses to build one without a scanner, and `runOnce` throws `scanner_not_configured` before its first RPC. A missing or unusable scanner is a hard failure, never a clean result.

### Scanner configuration (exactly one)

| Variable | Required | Meaning |
|---|---|---|
| `WORKER_CLAMAV_HOST` | one of the two | `clamd` host. With it, `WORKER_CLAMAV_PORT` (default `3310`) may be set. |
| `WORKER_SCANNER_URL` | one of the two | HTTP scan endpoint. Must be `https://`, or `http://localhost` / `http://127.0.0.1`. Requires `WORKER_SCANNER_TOKEN`. |
| `WORKER_SCANNER_TOKEN` | with the URL | Bearer token for the HTTP scanner. A URL without a token is refused: an unauthenticated scan endpoint accepts uploads from anyone who can reach it. |

Configuring both, a scanner option without its scanner, or neither, is refused at startup with a `config_*` reason code.

### Verdict parsing is strict

- **ClamAV**: exactly one reply line. `stream: OK` is clean; `stream: <signature> FOUND` is infected; anything else (an `ERROR` line, two lines, an empty reply, a reply over 1 KB) is an error.
- **HTTP**: the body must be a JSON object with `verdict` (`"clean"` or `"infected"`), or `clean` (boolean), or both **only when they agree**. These are all errors, never clean:
  - `{"verdict":"clean","clean":false}` and `{"verdict":"infected","clean":true}` (contradictory),
  - `{"verdict":"clean","signature":"..."}` (a clean verdict carrying a detection signature),
  - an unknown verdict word, a non-boolean `clean`, a non-string `signature`, a non-object body, non-JSON,
  - a non-2xx status, a reply over 1 KB, a request that was aborted (reported as a timeout), or a network failure.

### Data residency: the HTTP scanner leaves the project

`ClamAvScanner` sends bytes only to a host the operator names in `WORKER_CLAMAV_HOST`, normally a sidecar in the same deployment. `HttpMalwareScanner` sends the **full evidence file** to whatever host `WORKER_SCANNER_URL` names. That host sees the bytes, and the transfer leaves the Supabase project region (`eu-central-1` for the TEST project) unless the scanner is deployed in it. Evidence files are HSE records with personal data. Before enabling the HTTP scanner, the owner must confirm: where the scanner runs, its region, its retention of the bytes it receives, its own access controls, and that this transfer is acceptable for the data. Until that is confirmed, configure ClamAV.

### Processing Outcomes & Fail-Closed Contract

| Outcome | Condition | Database RPC Action | Storage Action | Worker Exit / Alert |
|---|---|---|---|---|
| **`clean`** | Layer 1 matches the declared MIME **AND** Layer 2 returns a positive clean verdict. | `api.evidence_worker_report_scan(..., 'clean', sha256, size, detectedMime, objectId, objectEtag)` | Object stays in `sentriq-hse-evidence`. | `typeVerified++`, exit `0` (if no other errors/alerts). |
| **`infected`** | Layer 1 passes, Layer 2 detects malware. | `api.evidence_worker_report_scan(..., 'infected', ...)` then `api.evidence_worker_quarantine` → `api.evidence_worker_quarantine_done` | Moved from `sentriq-hse-evidence` to `sentriq-hse-quarantine` via `POST /storage/v1/object/move`. | `infectedDetected++`, `quarantined++`. If the move fails: `quarantine_stuck` alert, exit `1`. |
| **`type_rejected`** | Layer 1 fails (wrong or unrecognised format). Not a malware verdict. | `api.evidence_worker_report_scan(..., 'type_rejected', null, ...)` then cleanup deletes the object after the 7-day rejection retention | Deleted from `sentriq-hse-evidence` by `api.evidence_worker_cleanup` → `_done`. | `typeRejected++`, `deleted++`. |
| **`scanner_error` (fail closed)** | Scanner missing, unreachable, timed out, protocol error, ambiguous or contradictory reply. | **No `report_scan` call.** The row stays `not_scanned` and is retried next run. | Object untouched. | `scanErrors++`, `errors++`, alerts `scanner_failed` and `errors`, exit `1`. |

**Fail-Closed Rule**: a scanner failure, timeout, or ambiguous reply **never** produces `clean`. A run with no scanner does not start at all.

Known state-semantics defect (database side, not this worker): `api.evidence_worker_report_scan` currently stores `type_rejected` as `scan_state = 'infected'`, because the `evidence_scan_state_check` constraint has no `type_rejected` value. The scan-results table records the real reason, so the two cases are distinguishable there; the display column is not. A draft migration in the database repository (`elmasry-platform/sentriq`) separates them.

## Safety & Security Invariants

- **Fixed 6-RPC allowlist (`worker/src/rpc.ts`)**: only `evidence_worker_pending_scans`, `evidence_worker_report_scan`, `evidence_worker_quarantine`, `evidence_worker_quarantine_done`, `evidence_worker_cleanup`, and `evidence_worker_cleanup_done`, always with bound parameters (`$1::type`).
- **Role & TLS enforcement (`worker/src/config.ts`)**: `WORKER_DATABASE_URL` must authenticate as `sentriq_evidence_worker` (or the pooler form `sentriq_evidence_worker.<project-ref>`). Any `sslmode`, `ssl`, `sslcert`, `sslkey`, or `sslrootcert` query parameter is refused so `ssl: { rejectUnauthorized: true }` cannot be overridden.
- **Bucket confinement (`worker/src/storage.ts`)**: only `sentriq-hse-evidence` and `sentriq-hse-quarantine`. Path traversal (`..`), leading slashes and control characters in storage keys are rejected before any HTTP call.
- **Log scrubbing (`worker/src/log.ts`)**: only UUIDs, counts, booleans and short snake_case event codes pass `scrub()`. Storage keys, file names, SHA-256 hashes, virus signatures, tokens and database error messages become `[omitted]`.
- **Single-host run lock (`worker/src/lock.ts`)**: prevents overlapping runs on one host (stale after 15 minutes; exits `3` if held). It does not coordinate separate hosts.

## Scheduled Execution & Monitoring

Scheduled execution is not part of this change. The worker runs one batch per invocation and exits with the codes below. The host schedule and the monitoring wrapper land separately, once the worker's runtime environment is decided.

### Exit Codes & Operational Alerts

| Exit Code | Meaning | Required Monitoring Action |
|---|---|---|
| `0` | Batch completed with zero errors and zero alerts. | Normal operation. |
| `1` | Execution failure: config error (including a missing scanner), DB/Storage error, scanner failure, stuck quarantine move. | **Critical alert**: page on-call; check the scanner daemon, DB connectivity, Storage token expiry. |
| `2` | Operational alert with zero hard errors (`pending_older_than_60_min`, `infected_not_quarantined_over_15_min`, `backlog_may_remain`, `deadline_hit`, `same_file_refused_3_runs`). | **Warning alert**: inspect the backlog and the quarantine queue. |
| `3` | Lock held by an active run on the same host. | Informational; alert only if repeated for over 15 minutes. |

## Tests

`npx jest worker/src` — 24 tests, no database, no Supabase Storage, no ClamAV daemon, no network:

- the end-to-end batch (clean / infected / type-rejected / quarantine move failure) against the in-process Storage and ClamAV fakes,
- ClamAV: genuine clean, genuine infected, `ERROR` reply, dropped connection, no reply (timeout), oversized reply, multi-line reply,
- HTTP scanner: genuine clean, genuine infected, every contradictory and malformed body listed above, HTTP 500/401, non-JSON, network failure, abort,
- configuration: no scanner, two scanners, token without URL, URL without token, bad port, bad URL, `createScanner` with no scanner,
- a run with no scanner refuses before any RPC, any Storage read, and any database query,
- the scan input is the whole object: a missing buffer throws instead of falling back to the 4 KB header prefix, which would let the rest of the file through.

Not tested, and not claimed: a real Supabase Storage bucket, a real `clamd`, a real Postgres connection, the pooler, and the worker database login. See `worker/IDENTITY.md`.

## Commands

- Build worker: `npm run worker:build`
- Dry-run once: `npm run worker:once`
- Apply mode once: `WORKER_APPLY=yes npm run worker:once -- --apply`
