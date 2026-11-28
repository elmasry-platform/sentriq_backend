# Pool storm on TEST: what it can do to the apply and the smoke run, and when to stop

> See also: [test-apply-060-067.md](test-apply-060-067.md), [test-apply-068-evidence.md](test-apply-068-evidence.md), [../README.md](../README.md).
Facts (read-only, measured 12:42 to 2:07 Cairo): about 60 to 68 rollbacks per second on the TEST database, all 10 PostgREST connections (user `authenticator`) active all the time, no lock waits, no cron job, not from QA's calls (their form RPC calls were counted once each). Originator unknown. It started before or at 12:34 and had not stopped at 2:07. Users saw "Timed out acquiring connection from connection pool".
Not affected: my management-API connections (they bypass PostgREST), so a migration apply itself can still run.

## What it can do
1. Apply (management API): the transaction runs, but with 65 rollbacks/s of load, statements are slower and any `lock` taken by the migration (ALTER, CREATE OR REPLACE on busy functions, trigger changes on hse.form_templates) can queue behind PostgREST sessions; a long wait could hit the statement timeout (3 s limit on some paths) and the apply fails (clean rollback, nothing half-applied because each step is one transaction).
2. Before/after counts and catalog diff become noisy: `xact_rollback`, pg_stat_statements and activity numbers move for reasons unrelated to the migration. Judge only by catalog objects and counts of schema_migrations/roles/role_permissions.
3. PostgREST schema cache: after a migration PostgREST must reload its schema cache; with a saturated pool the reload or the first RPC calls can time out, so new functions may look "missing" for a while (404 / PGRST202) even though they exist. Check with pg_proc first, then retry the RPC.
4. QA smoke (file 2): calls need a free PostgREST connection. With all 10 busy they wait and fail at 15 s (reported as STORM/TIMEOUT). A timeout is NOT a product failure and not proof the function works or fails. Worse: a smoke run adds load; a timed-out call may still run later on the server (the client aborted, the statement did not), which can leave a half-done flow (e.g. start applied, answers not) and change revisions. Re-running creates a new inspection id, so it is safe to repeat, but do not count a partial run.
5. Concurrency: the 064 lock test (second session holding a row lock) is meaningless under the storm: waits can come from the pool, not the lock.

## Added after REVIEW 151
- Every apply and rollback transaction starts with `set local lock_timeout='3s'` and `statement_timeout='15s'` so a queued ALTER under the storm fails fast instead of blocking everything.
- The 064 lock test (55P03) is marked NOT RUN, not PASS, while the storm is on.
- If the storm is still on at 10 AM, the apply waits or Mohamed decides; it never starts in spite of it.
- The smoke run needs its own approval line ("one smoke inspection in QA Co 1"), separate from the migration apply.

## Stop conditions (any one: stop, do not continue to the next step, report to the parent)
- Before starting: two `xact_rollback` samples 10 s apart differ by more than 30, or all 10 `authenticator` connections are active: do not start the apply (the storm is still on).
- During apply: a step's dry run or real run takes more than 10 s, errors with a timeout or lock error (55P03, 57014), or the check query of the step does not return the expected result: roll back that step with its stored rollback and stop.
- Counts: schema_migrations is not +1 per applied step, or iam.roles is not 9, or iam.role_permissions is not 22: stop and roll back the last step.
- During smoke: two STORM/TIMEOUT results in a row, or any FAIL: stop, do not retry in a loop (a retry loop adds to the storm), report with the printed response.
- Never kill sessions, restart PostgREST or pause the project without the owner's explicit approval; those are the storm's possible fixes but are not mine.
