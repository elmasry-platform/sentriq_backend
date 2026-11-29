# Evidence Worker (DRAFT, mocked tests only)

Status: local draft. Not deployed, not run against any database or Storage, no scheduler. Written against DE's local drafts 084 and 085 (signatures read from the migration text). Nothing here is evidence that the Worker works.

What it is: a one-shot program. It runs once, handles a small batch, prints a JSON summary and exits. Where and how often it runs is the owner's decision.

## What it does
1. Asks the database for pending files (`evidence_worker_pending_scans`), reads each stored object with its own Storage credential, and checks the first bytes: JPEG, PNG or PDF only, and the detected type must equal the type declared for the file. HEIC and every other type are rejected. It hashes the whole object (sha256, streamed) and reports `clean` (with hash, size, detected type, object id and etag) or `type_rejected` (`evidence_worker_report_scan`).
2. Moves files that the database lists for quarantine into `sentriq-hse-quarantine` and reports each move (`evidence_worker_quarantine`, `evidence_worker_quarantine_done`).
3. Asks the database which expired or retained objects may be deleted and deletes them, then reports each deletion (`evidence_worker_cleanup`, `evidence_worker_cleanup_done`). Per DE's 085 text, a non-dry cleanup call also rejects expired pending rows inside the database.

## What "clean" means here
The database state is called `clean`. In this draft it means only: the file header looks like the declared type ("type verified"). It is NOT a malware scan and the files are NOT known to be virus-free. There is no malware engine in this draft. The Worker never reports `infected` by itself. The quarantine path exists because the database has an `infected` state; in the tests it runs on SIMULATED database answers only. A real malware engine is an open owner decision.

## Safety rules in the code
- Exactly 6 database functions, a fixed list (`worker/src/rpc.ts`). No other SQL. The function name never comes from data. Database error text is never logged: only a lower-case error name or the SQLSTATE.
- Dry-run is the default. Real changes need the flag `--apply` AND `WORKER_APPLY=yes`. Any other command-line argument is refused, so no secret can arrive through argv.
- The database login must be the limited role (`sentriq_evidence_worker`, or the pooler form `sentriq_evidence_worker.<project-ref>`); any other login is refused before connecting. TLS is required.
- Storage: only the two buckets `sentriq-hse-evidence` and `sentriq-hse-quarantine`, only read, move and delete, only keys that pass a check. Buckets come from constants, not from database answers (an answer that names another bucket is refused).
- Logs: one JSON line per event with ids (UUIDs), counts, booleans and short names only. Any other string is replaced by `[omitted]`, so storage keys, file names, hashes and secrets cannot be logged.
- Timeouts: 60 s per object, 5 minutes per run (a hit deadline raises an alert); 10 s connect timeout.
- Run lock (a lock file): a second run on the same host is refused (exit 3). It does not stop runs on different hosts; the database functions are idempotent and take row locks, and the runner must run a single schedule.
- Exit codes: 0 ok, 1 failure, 2 alert raised, 3 lock held.
- A report refused by the database for any reason other than `evidence_not_pending` or `evidence_object_changed` counts as an error (alert, exit 1). The same file refused in 3 runs in a row raises `same_file_refused_3_runs` (counts kept per evidence id in a small state file, `WORKER_STATE_PATH`, same host only; real runs only).
- ETag race: the ETag of the Storage read response must equal the one the database listed (weak marker and quotes ignored); a mismatch or a missing ETag is refused, nothing is reported. The object id is not in the read response, so only the ETag is compared here; the database compares the object id itself when it records the result. Unverified against real Storage.
- Alerts (log and exit code only; who receives them is the runner's job): any error, deadline hit, pending older than 60 minutes, infected not quarantined within 15 minutes or quarantine stuck, backlog may remain (a full batch). Ages need a `createdAt` field in the database answers; 084 does not return one, so today the age rules are inactive and the log says `backlogAgeUnknown`. DE would need to add `createdAt` to `evidence_worker_pending_scans` and `evidence_worker_quarantine`.

## Secrets (the Worker holds exactly two; rotation owner PENDING the owner's decision)
1. `WORKER_DATABASE_URL`: connection string of the limited database role, with its password.
2. `WORKER_STORAGE_TOKEN`: one Storage credential. The reviewed choice is a dedicated Worker Auth user whose token is limited by Storage policies to the two buckets and to get, move and delete. Creating that user is a write to the Auth tables and the policies are DE's; both need the owner's approval and neither exists. Full-access project keys and the service-role key are not acceptable.
Plus the non-secret `WORKER_SUPABASE_URL` (a `https://<ref>.supabase.co` address).
Both secrets come from the process environment, set by the runner from the Vault. They are never written to a file, a log, an error message or the command line. Who rotates them and how often is not decided. Token expiry (about 1 hour for a user token): proposal is one fresh token per run, minted by the runner just before the Worker starts (the run limit is 5 minutes, so one token covers it). There is no refresh step in the code. A 401/403 from Storage ends that object with the error name `storage_token_refused` (alert). How the runner gets a fresh token is not designed and is part of the owner's credential decision. All Storage calls remain unverified against real Storage.

## Not built or not proven
- `pg` is pinned to exactly 8.23.1 in `worker/package.json` with its own `worker/package-lock.json` (15 packages: MIT/ISC licenses; `npm audit` on the lockfile found 0 vulnerabilities on Nov 29). It is NOT in the Nest app's `package.json`, and `worker:install` uses `npm ci --ignore-scripts`. Needs Reviewer acceptance. Tests use a fake database client, so `pg` itself has never been run here.
- TLS: node-pg can let a `sslmode` parameter in the URL override the `ssl` option set in code, so the config refuses any `sslmode`, `ssl`, `sslcert`, `sslkey` or `sslrootcert` parameter in the URL (tested). The code sets `ssl: { rejectUnauthorized: true }`. Certificate checking against the real server has not been tested; it must be tested on the first real read-only connection. node-pg also reads PG* environment variables as defaults (for example PGSSLMODE); the runner must not set any.
- The Storage move call (`POST /storage/v1/object/move` with `destinationBucket`) and the object read are written from memory of the Storage API and are not verified against real Storage. Mocked only.
- 25 MB timing, memory use of streaming, and behavior under real Storage errors are unmeasured.
- No scheduler, no alert receiver, no run history beyond the log.
- Order follows DE's `_done` text: move or delete first, then report; the database checks the Storage state itself.

## Commands
- `npm run worker:build` then `npm run worker:once` (dry-run). Real mode: `WORKER_APPLY=yes npm run worker:once -- --apply`. Do not run either against TEST without the owner's approval of that step.

## Runbook notes
- One schedule only. The lock file is per host and goes stale after 15 minutes (a crashed run is then taken over). It does not protect against two hosts or two schedules; do not create them.
- The run limit is 5 minutes and 20 rows per list, so a backlog drains over several runs; `backlog_may_remain` alerts in real mode.
- Set `WORKER_LOCK_PATH` and `WORKER_STATE_PATH` to a private writable directory; the defaults are in the temp directory.
- Install: `npm run worker:install`, `npm run worker:build`, then `npm run worker:once` (dry-run).
