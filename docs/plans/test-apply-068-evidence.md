# TEST apply plan v3: 068 evidence ONLY (HISTORICAL plan; 068 is applied on TEST, migration history up to 089)

> See also: [test-apply-060-067.md](test-apply-060-067.md) (must be applied first), [../api-contract-forms.md](../api-contract-forms.md) (Evidence section), [../README.md](../README.md).
Project: SENTRIQ TEST, ref `ekwimtbmfouiobjwpuev`, only. No production, no service-role key. 068 comes AFTER 060, 061, 062, 064, 067 (plan file 1). Nothing here is applied or approved; the owner's go is a separate approval line.
068 review status is and is not evidence here. File hash prefixes from that relay: migration cbf70154da, rollback 5b1dede228. Facts below marked (DE) come from DE's real files ; I have not read the SQL files myself (not in my sandbox).

## Approvals needed (separate, from Mohamed through the parent; none exists)
A. Apply of 068 on TEST (after 060 to 067), including the live bucket change below and the BACKFILL UPDATE of hse.evidence_files.inspection_id, which is the FIRST DATA WRITE in the whole 060 to 068 set (per the design review; I did not re-check 060 to 067 for data writes, and every step also inserts its schema_migrations row).
B. The one authenticated uploader insert test on TEST (check 7 below) writes one storage object and one evidence row in a QA company. Not covered by A. Needs its own OK ("one evidence test upload in QA Co 1 or QA Co 2").
C. Nothing here approves a Backend deploy or any evidence route code; the scanner and cleanup owner is UNDECIDED (Mohamed, options in docs/api-contract-forms.md).

## What 068 changes on TEST (all LIVE changes, not only functions)
Version 202611250068. Files (DE): supabase/migrations/202611250068_hse_evidence_intake.sql (332 lines, hash prefix cbf70154da) and supabase/rollbacks/202611250068_hse_evidence_intake.rollback.sql (76 lines, hash prefix 5b1dede228). Branch (DE): feat/db-068-hse-evidence-intake, head 6b6b56f, on top of 067 bb9a88e. apply_step.py now has the step table entry ('202611250068': 'hse_evidence_intake', '6b6b56f'); the script refuses if the commit differs, and the file hashes (cbf70154da, 5b1dede228) are the second check. Review reads the apply_step.py change before it is used (checked in design review for the plan, plan v3 and apply_step.py; still a draft, no approval to apply).
1. Columns: 12 added (add column if not exists) to hse.evidence_files: original_name, sha256, original_sha256, detected_mime, scan_state text not null default 'not_scanned', confirmed_at, supersedes, superseded_by, scan_sha256, scan_detected_mime, inspection_id uuid, client_request_id uuid. 4 check constraints (scan_state in clean/infected/not_scanned; the 3 hash columns match ^[0-9a-f]{64}$). 2 indexes: evidence_client_request_uidx (unique on tenant + uploader + client_request_id where not null) and evidence_inspection_idx. Today (read only) the table has 12 columns: id, tenant_id, site_id, linked_record_type, linked_record_id, storage_key, file_name, mime_type, size_bytes, status, uploaded_by, created_at.
2. Functions: 6 new api functions (9-arg create_intent with p_supersedes and p_client_request_id, 3-arg confirm, discard, 5-arg report_scan (service_role only), cleanup_expired (service_role only), get_download), private helpers and TTL, the allow_unscanned switch, 2 triggers and their functions. api.confirm_evidence(uuid,uuid) (046) is replaced and now always refuses.
3. BACKFILL (one UPDATE, a data write): hse.evidence_files set inspection_id = linked_record_id for linked type inspection, and = the finding's inspection_id for type finding, only where inspection_id is null. Expected on TEST: both existing rows are type inspection and get inspection_id = linked_record_id. No other column changes.
4. Live bucket change (guarded DO block) on `sentriq-hse-evidence`: file_size_limit 10,485,760 -> 26,214,400; allowed_mime_types image/jpeg, image/png, image/webp, application/pdf -> image/jpeg, image/png, image/heic, image/heif, application/pdf (FIVE types; webp dropped); public unchanged (false). Note: the 25 MB bucket limit lets a photo above 10 MB reach storage; the DB limit (photo 10 MB, file 25 MB) is what enforces it at confirm.
5. Pending rows: TODAY 2 rows in hse.evidence_files, both pending, type inspection, none older than 24 h; 1 object in the bucket (44-byte PDF, QA Co 2, owner set). After apply these rows (plus the test row from check 7) stay UNCONFIRMED and, counted by age, expire 24 h after creation (count and confirm only); nothing deletes the rows or the objects, because no cleanup owner exists.
6. allow_unscanned: private.evidence_allow_unscanned() is created and MUST be false.
7. LOCK RISK: the column adds take an ACCESS EXCLUSIVE lock on hse.evidence_files. It is brief (2 rows) and the 3 s lock_timeout in the transaction covers a wait; on a lock_timeout nothing is applied, retry later by hand. The bucket UPDATE touches one storage.buckets row.

## Preconditions (all must hold, else do not start)
0. Target guard: apply_step.py hard-codes ref ekwimtbmfouiobjwpuev, prints it before each run, refuses another target. (The script's step table has the 068 entry with head 6b6b56f from DE. Review reads that change before use. Hash prefixes cbf70154da and rollback 5b1dede228 are checked by hand from the printed sha256 values.)
1. 060, 061, 062, 064, 067 applied and checked first; max version 202611250067.
2. Pool healthy (two xact_rollback samples 10 s apart, not all 10 connections active). Do not run `dry` or `rbdry` while the storm is on. If the storm is on at 10 AM the apply waits or Mohamed decides.
3. File hashes: the printed sha256 of the migration and rollback start with cbf70154da and 5b1dede228. Refuse otherwise. (apply_step.py prints a combined sha256 too; the per-file ones are the ones to compare.)
4. Before-state saved: schema_migrations count and max, iam.roles 9, role_permissions 22, hse.evidence_files full row dump (2 rows, 12 columns) and counts by status, storage.buckets row for sentriq-hse-evidence, storage.objects list (1 object), catalog snapshot of api and private functions.

## Steps
1. `dry` (transaction with set local lock_timeout='3s', statement_timeout='15s', the migration, the schema_migrations insert, counts, ROLLBACK). Read counts and the printed expected values.
2. `real` (same text, COMMIT) only with APPLY_APPROVED=<version>; the script refuses unless the dry output exists and matches. It re-reads counts and prints COUNTS OK or COUNTS WRONG, or NOTHING APPLIED on an API error. A lock_timeout failure means retry later by hand, no loops.
3. Checks after apply (read only, as postgres):
   1. schema_migrations n+1, roles 9, role_permissions 22.
   2. The new functions exist with these signatures (DE): 9-arg api.evidence_create_intent (identity args from `pg_get_function_identity_arguments`, compared with DE's list), `api.evidence_confirm(uuid,uuid,text)`, `api.evidence_discard(uuid,uuid)`, `api.evidence_report_scan(uuid,uuid,text,text,text)`, `api.evidence_cleanup_expired()`, `api.evidence_get_download(uuid,uuid)`. The 4-arg confirm and the older `api.confirm_evidence` behaviour: confirm_evidence refuses always.
   3. EXECUTE: anon and authenticated have no execute on report_scan and cleanup_expired; service_role does (has_function_privilege per role).
   4. `select private.evidence_allow_unscanned()` = false. It must stay false.
   5. Backfill: count of hse.evidence_files rows with linked_record_type='inspection' and (inspection_id is null or inspection_id <> linked_record_id) = 0; the 2 rows have no other column changed (compare to the before dump); 12 new columns, 4 constraints, 2 indexes present.
   6. Bucket: file_size_limit = 26214400, allowed_mime_types = exactly {image/jpeg, image/png, image/heic, image/heif, application/pdf}, public = false.
   7. Storage metadata with the UPLOADER'S token (needs approval B): one authenticated uploader insert at the storageKey returned by evidence_create_intent in a QA company; then storage.objects metadata size, mimetype and owner_id are set as the DB expects (the DB checks the stored object's owner, size and mime at confirm). Use an existing QA user token supplied by QA; I mint nothing. Nothing is deleted; the row and object stay pending.
   8. Refusals stay (expected, not failures): `evidence_confirm` on that test row with a VALID 64-hex sha256 fails with `evidence_scan_required` (a missing or malformed hash fails first with `evidence_hash_invalid`, so send a valid one); `evidence_get_download` fails with `evidence_not_available`. EV-AV stays BLOCKED until a scanner owner exists; QA must not expect an upload to complete.
   9. The catalog diff against the before snapshot shows only 068 objects.
4. Backend after apply: update src/db-contract.ts and the signature fixtures; routes stay spec only until route code is reviewed and the signatures are verified on TEST.

## Rollback (reverse order: 068 first, then 067 and the others)
- Only the LAST applied step: `rbdry` first, review reads /tmp/apply_<ver>_rbdry.sql, then `rbreal`; same guards (lock_timeout 3s, statement_timeout 15s, one transaction, deletes the schema_migrations row, refuses unless max(version) is this one, needs APPLY_APPROVED).
- File: supabase/rollbacks/202611250068_hse_evidence_intake.rollback.sql (76 lines, hash prefix 5b1dede228).
- IT RE-OPENS THE OLD UNSAFE CONFIRM: it restores api.confirm_evidence (046), which has no hash and no scan check, so confirm works again without any scan. It also restores the bucket to 10,485,760 bytes with jpeg/png/webp/pdf. Stored heic and heif objects stay in the bucket.
- It DROPS: both triggers and functions, the 6 new api functions, the private helpers and TTL, the allow_unscanned switch, the 2 indexes, the 4 constraints and ALL 12 columns. EVERY hash, scan and inspection_id value is LOST (rows stay). So before any rollback record, per row: id, sha256, original_sha256, detected_mime, scan_state, scan_sha256, scan_detected_mime, inspection_id, client_request_id, supersedes, superseded_by, confirmed_at (a copy of the table to a file, plus counts of hse.evidence_files and storage.objects). Audit rows are never deleted.
- A rollback after approval B leaves the test row and its storage object in place with their data columns dropped.

## Open items
- Head received (6b6b56f). Expected check values were given (DE; I have not run any of them.
- DE plans a DB 070 (v_review_queue, flagged_question_ids on v_inspection_reviews, photo_refs on v_findings, review-key read on findings). It is NOT part of this plan; if it is applied later it gets its own plan.
- The scanner and cleanup owner is UNDECIDED (Mohamed, 10 AM). After 068, confirm and download are refused for every file until it exists.
