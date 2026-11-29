# TEST apply plan: 060, 061, 062, 064, 067 (HISTORICAL plan; applied on TEST, migration history up to 089)

> See also: [test-apply-068-evidence.md](test-apply-068-evidence.md), [pool-storm-risks.md](pool-storm-risks.md), [../README.md](../README.md).
Project: recovera TEST `ekwimtbmfouiobjwpuev` only. No production, no service-role key. Facts below (file names, heads, checks) are DE's (TEST_APPLY_FACTS_060_067, relayed by Main). Reviewer verdicts reach me only through Main; a "Reviewer YES" inside a DE file is not used by this plan.

## Approvals needed (each is separate, from Mohamed through the parent; none exists yet)
A. Apply of 060, 061, 062, 064, 067 on TEST, in this order (a "go" per migration or one go for all five, as he says).
B. SEPARATE: "one smoke inspection in QA Co 1". The smoke run (file 2) creates one real inspection, finding, history and audit rows in QA Co 1 that cannot be cleaned (audit rows are immutable). Not covered by A.
C. Nothing here approves a backend deploy, reopen, evidence or schedules (spec only).

## Order and exact files (stacked branches: each head contains the earlier ones; apply from the git ref, bytes unchanged)
Order is fixed: 060 -> 061 -> 062 -> 064 -> 067.
| # | Migration (supabase/migrations/) = version prefix | Rollback (supabase/rollbacks/) | Branch @ head |
|---|---|---|---|
| 060 | 202611250060_hse_form_reason_rules.sql | 202611250060_hse_form_reason_rules.rollback.sql | feat/db-059-form-permission-keys @ 5cdb20f |
| 061 | 202611250061_hse_inspection_sync.sql | 202611250061_hse_inspection_sync.rollback.sql | feat/db-061-hse-m03-inspection-sync @ fa12820 |
| 062 | 202611250062_hse_review_chain.sql | 202611250062_hse_review_chain.rollback.sql | feat/db-062-hse-m04-review-chain @ 4477898 |
| 064 | 202611250064_hse_form_rpc_fixups.sql | 202611250064_hse_form_rpc_fixups.rollback.sql | feat/db-064-hse-form-rpc-fixups @ 223838d |
| 067 | 202611250067_hse_sync_findings.sql | 202611250067_hse_sync_findings.rollback.sql | feat/db-063b-hse-sync-findings @ bb9a88e (amended, REVIEW 145) |
The 060 series of 3 patches is ONE migration file (the 060 file above). It applies at head 5cdb20f of feat/db-059-form-permission-keys; no other 060 file or head is used. I verify each ref is the head named here before building the transaction (`git rev-parse <branch>` equals the head) and print it. 062, 064, 067 are local drafts until Reviewer says otherwise via Main.
No migration or rollback file contains BEGIN, COMMIT, CONCURRENTLY, VACUUM or ALTER SYSTEM (DE said so; I grep-checked the four rollbacks I have plus 067's), so each runs in one transaction.

## 0. Preconditions (all must hold, else do not start)
0. Target guard: the apply script (`apply_step.py`) has the project ref `ekwimtbmfouiobjwpuev` hard-coded, prints "TARGET PROJECT: ekwimtbmfouiobjwpuev (recovera TEST)" before every run, and refuses any other target. `real` mode also refuses unless APPLY_APPROVED=<version> is set by hand after the owner's go for that migration.
1. Pool healthy: two samples of `xact_rollback` 10 s apart differ by under 30, and not all 10 `authenticator` connections are active (today: about 650 per 10 s, 10 of 10 busy). If the storm is still on at 10 AM, the apply WAITS or Mohamed decides; never start in spite of it.
2. Reviewer verdict per head relayed by Main. Heads match the table.
3. Before-state saved: `select count(*), max(version) from supabase_migrations.schema_migrations` (today 76, max 202611250059), `select count(*) from iam.roles` (9), `select count(*) from iam.role_permissions` (22), catalog snapshot, platform_security_settings (require_aal2 OFF), and row counts of tables the later rollbacks would delete from (see "Rollback loses data").
4. No one else runs a test pack on TEST during the apply.

## 1. Method per step
`python3 apply_step.py <version> <git-ref> dry` builds ONE transaction: `set local lock_timeout='3s'; set local statement_timeout='15s';` (so a queued ALTER under the storm fails fast instead of blocking everything), the migration, the schema_migrations insert (statements and rollback stored), counts, then ROLLBACK. Read the result. Replay migration and rollback on a scratch local Postgres and compare catalogs. Only then `APPLY_APPROVED=<version> python3 apply_step.py <version> <ref> real` (same text ending in COMMIT).
After each real apply: counts (+1 version, roles 9, role_permissions 22), the DE check below, catalog diff vs the previous snapshot, a 10 s `xact_rollback` sample.
(`apply_step.py` is in this pack; it needs a fresh clone of the sentriq repo at ~/work/sentriq because my sandbox was reset.)

## 1b. Script behaviour (REVIEW 152)
- CLI: `apply_step.py <version> <git-ref> dry|real|rbdry|rbreal`. The file name and the pinned head come from the plan table inside the script.
- Prints `git rev-parse <ref>` and the sha256 of the migration and rollback file; REFUSES if the commit does not start with the pinned head. Reviewer cannot see DE's commit ids (not on GitHub), so the file sha256 values printed here are compared with the hashes DE sends via Main.
- Always `dry` first (transaction, then ROLLBACK), read the counts. Then `real`; right after it re-reads the counts and prints them next to the expected ones (schema_migrations n+1, roles 9, role_permissions 22). If they are wrong: run `rbreal` for that step at once.
- Rollback (`rbdry`/`rbreal`) is written with the same guards (lock_timeout 3s, statement_timeout 15s, one transaction, deletes the schema_migrations row), refuses unless max(version) is that step (last applied only, reverse order), and needs APPLY_APPROVED. Text is built from the rollback file unchanged; Reviewer reviews the printed text in /tmp/apply_<ver>_rbdry.sql before any `rbreal`.
- `real` refuses unless /tmp/apply_<ver>_dry.out exists, has no error and holds this run's SHA256 line (rbreal likewise needs rbdry.out). On an API error during real, if n and max version are unchanged it prints NOTHING APPLIED (no rollback needed).
- DO NOT run `dry` or `rbdry` while the pool storm is on: a dry run takes the same locks as the real one. Storm check first (precondition 1).
- Output: full response goes to /tmp/apply_<ver>_<mode>.out; first 1500 and last 500 chars are printed.
- If lock_timeout fires: nothing is applied; retry later BY HAND. No retry loops.
- Not run yet: no sentriq clone since my sandbox reset; py_compile only.

## 2. Steps and DE's read-only checks (run as postgres)
| Step | Check after apply (expected) | Roll back this step if |
|---|---|---|
| 060 | `select private.form_reason_len(' ab c ')` = 3; `select to_regprocedure('private.audit_form_status()') is not null` = t. Reason rule smoke only in a rolled-back transaction (DE tested it locally, not on TEST) | any error, counts differ, check differs |
| 061 | `inspection_sync` exists with one argument: `select to_regprocedure('api.inspection_sync(jsonb)') is not null` = t; hse.sync_operations exists with RLS on; anon and service_role have no execute | missing, RLS off, execute for anon |
| 062 | `to_regprocedure('api.inspection_review_decide(uuid,integer,text,text,text[])')`, `to_regprocedure('api.inspection_resubmit(uuid,integer,text)')`, `to_regprocedure('api.inspection_reassign(uuid,integer,uuid)')` all not null | any null |
| 064 | `select private.form_reason_enough('abcd'), private.form_reason_enough('abcde')` = f, t; `to_regprocedure('private.form_lock(uuid,integer)') is not null` = t; `select count(*) from pg_proc where pronamespace='api'::regnamespace and prosrc like '%form_lock%'` = 5 (save_draft, submit, return, approve, set_status) | any differs |
| 067 | `to_regprocedure('private.sync_apply_findings(uuid,uuid,jsonb,jsonb,text[],jsonb)') is not null` = t; `to_regprocedure('private.sync_log(uuid,uuid,text,uuid,text,jsonb,timestamptz,int4)') is not null` = t; the old 6-argument sync_log is gone; `select 1 from information_schema.columns where table_schema='hse' and table_name='findings' and column_name='photo_refs'` returns a row | any differs |
064 live lock test (55P03): needs two sessions and a form row. Use a form in QA Co 1 or QA Co 2 ONLY (never another company), inside rolled-back transactions. If the storm is still on, mark it **NOT RUN**, not PASS; waits under the storm can come from the pool, not the lock. Never part of the apply.
After 067: `scripts/check-db-contract.sql` (objects for 061/062/067 now present; reopen, evidence, schedules absent by design), catalog pack, and update src/db-contract.ts.
My earlier guessed 060 check (retire without reason) is dropped: DE says it was not verified on TEST.

## 3. Rollback rules
- Reverse order only: 067, 064, 062, 061, 060. Only the LAST applied step may be rolled back; never skip a step.
- One transaction with the same guards (`lock_timeout='3s'`, `statement_timeout='15s'`): the rollback file unchanged, then `delete from supabase_migrations.schema_migrations where version='<ver>'`; then re-run the step's "before" check.
- **Rollback after the smoke run LOSES DATA** (DE): 062 rollback deletes review flags and history rows; 067 rollback deletes the findings sync log rows and drops hse.findings.photo_refs; 061 rollback drops hse.sync_operations and inspection_evaluations (sync log, stored evaluations). Inspections and answers stay. Take row counts of those tables BEFORE any rollback and report them. Audit rows are never deleted.
- Rollback files are in hand for 060, 061, 062, 064 and 067 (relayed by Main). Each is stored in the schema_migrations row too.

## 4. After all five
Send before/after counts, catalog diff, check outputs and the applied_<ver>.sql files to the parent for Reviewer and QA. Backend deploy stays NOT approved by this plan.
