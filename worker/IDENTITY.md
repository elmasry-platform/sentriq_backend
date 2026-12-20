# Worker database identity

Status: **designed and drafted, not applied, not verified end to end.** The worker has never connected to a database.

## What is true today (read-only catalog, Supabase TEST `ekwimtbmfouiobjwpuev` / `recovera`, 2026-12-06)

| Check | Observed |
|---|---|
| `sentriq_evidence_worker` attributes | `rolcanlogin = false`, `rolsuper = false`, `rolbypassrls = false`, `rolinherit = false`, `rolcreaterole = false`, `rolconnlimit = 3` |
| Password | none (`pg_authid.rolpassword is null`) |
| Session settings | `statement_timeout=30s`, `lock_timeout=5s`, `idle_in_transaction_session_timeout=30s` |
| Schema privileges | `USAGE` on `api` only (plus the default `public`). None on `hse`, `private`, `storage`, `iam`, `audit` |
| Table privileges | none |
| Routine privileges | exactly 6: `api.evidence_worker_pending_scans`, `evidence_worker_report_scan`, `evidence_worker_cleanup`, `evidence_worker_cleanup_done`, `evidence_worker_quarantine`, `evidence_worker_quarantine_done` — all `SECURITY DEFINER`, owner `postgres`, `search_path=""` |
| Memberships | `postgres` is a member of `sentriq_evidence_worker` (leftover; nothing needs it). The role is a member of nothing |

So the privilege set is already correct, and the role cannot log in. **Nothing has ever run**, and no evidence row has ever been scanned (`hse.evidence_scan_results` is empty; the 6 evidence rows are `not_scanned`).

## Design

Two roles, because a role that holds privileges should not also carry a password:

1. **`sentriq_evidence_worker`** — unchanged. `NOLOGIN`, `NOINHERIT`, `NOBYPASSRLS`, no table privileges, `USAGE` on `api`, `EXECUTE` on the 6 worker RPCs. It is the privilege set, and it can never authenticate.
2. **`sentriq_evidence_worker_login`** — new, created by `202612060003_hse_evidence_worker_login.sql`. `LOGIN`, `INHERIT` (so it can use the granted role), `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`, connection limit 3, the same three timeouts, **no password in the migration**, no grants of its own, and exactly one membership: `GRANT sentriq_evidence_worker TO sentriq_evidence_worker_login`.

Why this shape:

- The password never appears in a migration, a source file or git history. The migration creates the identity with **no password**; the owner sets one out of band (SQL editor, then straight into the vault). Until then the role cannot authenticate, and the worker refuses to start without `WORKER_DATABASE_URL`.
- Rotating the credential is a password change on the login role; rotating the *privilege set* is a change to the NOLOGIN role. Neither disturbs the other.
- The login role can never gain a privilege by accident: anything granted to it directly shows up in one verification query (it must stay empty), and everything else comes from the one membership.
- `NOINHERIT` on the privilege role means it cannot pick up privileges granted to roles it is a member of (there are none today; the check stays meaningful).

## Connecting

The worker must connect as `sentriq_evidence_worker_login`, through the Supavisor pooler in transaction mode:

```
postgresql://sentriq_evidence_worker_login.ekwimtbmfouiobjwpuev:<password>@aws-0-eu-central-1.pooler.supabase.com:6543/postgres
```

- Pooler host and mode read from the project's pooler configuration: `aws-0-eu-central-1.pooler.supabase.com:6543`, `pool_mode = transaction`, `is_using_scram_auth = true`.
- `worker/src/config.ts` refuses any other login name, and refuses `sslmode`/`ssl*` parameters so the code's `ssl: { rejectUnauthorized: true }` cannot be overridden.
- The direct host (`db.ekwimtbmfouiobjwpuev.supabase.co:5432`) is IPv6-only on this project unless the IPv4 add-on is enabled; the pooler is the path that works without it.
- The worker uses one connection per run, opens no transaction of its own beyond what each RPC does, and each RPC is a single statement. Transaction-mode pooling is therefore compatible.

## Owner steps (each one is a hosted change, so none of them is done by an agent)

1. Review and merge the migration in `elmasry-platform/sentriq`.
2. Apply it (the normal migration path). It creates the login role with no password.
3. Generate a long random password (32+ characters), set it:
   `alter role sentriq_evidence_worker_login password '<generated>';`
4. Store that password in the vault as the worker's database credential, and put the pooler URL above into `WORKER_DATABASE_URL` in the worker's runtime environment (never in a file in the repo).
5. Run the verification block below and confirm every line.
6. Only then provision `WORKER_STORAGE_TOKEN` and the scanner, and start the worker in dry-run.

## Verification block (read-only; run as `postgres`)

```sql
-- identity attributes: login enabled, nothing elevated, inherit on, connection limit 3
select rolname, rolcanlogin, rolsuper, rolbypassrls, rolinherit, rolcreaterole, rolcreatedb, rolreplication, rolconnlimit
  from pg_roles where rolname in ('sentriq_evidence_worker', 'sentriq_evidence_worker_login');
-- exactly one membership, and it is the privilege role
select r.rolname as role, m.rolname as member, am.admin_option
  from pg_auth_members am join pg_roles r on r.oid = am.roleid join pg_roles m on m.oid = am.member
 where m.rolname = 'sentriq_evidence_worker_login';
-- no direct grant of anything to the login role
select count(*) from information_schema.role_table_grants where grantee = 'sentriq_evidence_worker_login';
select count(*) from information_schema.role_routine_grants where grantee = 'sentriq_evidence_worker_login';
-- effective privileges: exactly the six, and nothing in hse/private/storage
select p.proname, has_function_privilege('sentriq_evidence_worker_login', p.oid, 'execute') as may_execute
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'api' and p.proname like 'evidence_worker%' order by 1;
select has_schema_privilege('sentriq_evidence_worker_login', 'hse', 'usage') as hse_usage,
       has_schema_privilege('sentriq_evidence_worker_login', 'storage', 'usage') as storage_usage;
```

From the worker host, with the real password (this is the part no agent can run):

```
psql "$WORKER_DATABASE_URL" -Atc "select session_user, current_user, (select rolbypassrls from pg_roles where rolname = current_user), (select rolsuper from pg_roles where rolname = current_user)"
```

Expected: `sentriq_evidence_worker_login|sentriq_evidence_worker_login|f|f`.

## What is NOT verified

- **A real connection with a password through the pooler.** A probe of `aws-0-eu-central-1.pooler.supabase.com:6543` shows Supavisor answers every username with a SCRAM request, including names that do not exist, so the probe cannot tell whether the role is reachable. The `psql` line above is the test, and it needs the password the owner sets.
- **TLS to the pooler from the worker host** with the certificate chain node-pg expects.
- **The worker's actual `session_user` inside a run.** It is asserted only by the `psql` line.
- **Whether Supavisor accepts a custom (non-`postgres`) role in transaction mode for this project.** Documented as supported; not demonstrated here.
- The `pg_hba`/network restrictions that decide which hosts may reach the pooler. Nothing in this repository controls them.

If any of these fails, the fallback is the direct connection string with the IPv4 add-on, then re-running the same `psql` check. Do not weaken the role to make a connection work.
