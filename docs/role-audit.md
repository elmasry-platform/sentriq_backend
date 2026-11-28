# Role audit: three-key employee and manager acting for an inspector

Mocked. Nothing here ran against a database. The Backend has no role logic: the database (RLS and api.* functions) decides under the caller's own token. `src/role-audit.http.spec.ts` simulates the DB answers written in DE's files (read contracts REVIEW 176, API contract 060-067, 069 and 070 patches, DE roles test REVIEW 145 item 4) and checks that the Backend (1) forwards only the caller's token and lets the caller name no other actor, and (2) turns each answer into the HTTP result below. Whether the DB really answers this way on TEST is NOT verified.

Three-key employee = hse.forms.read (tenant) + hse.inspections.read + hse.inspections.create (site). Manager = tenant manager (private.can_manage_tenant).

| Route | Three-key employee (simulated DB answer, HTTP) | Manager acting for an inspector |
|---|---|---|
| GET /v1/forms, /:id | RLS allows, 200 | 200 |
| POST /v1/forms, PUT /:id, submit, return, status, clone | no forms create key: 42501, 403 forbidden | needs the forms keys, DB decides |
| POST /v1/forms/:id/approve | 403 form_not_permitted (and the author cannot approve: 403 form_approver_must_differ_from_author with the DB hint) | same rule |
| GET /v1/inspections, /:id, /reviews, /history | 200. The read key shows ALL inspections at the site, not only the employee's own (gap 1) | 200 |
| GET /v1/inspections/review-queue (DB 070) | 200 rows, assignedToMe false (no review key) | 200 |
| GET /v1/inspections/:id/findings | 200 [] unless findings.read or manage (gap 4); after 070 a review-key holder also reads | 200 if the key is held |
| POST /v1/inspections/sync start | with only the create key: HTTP 200, op rejected template_version_retired_or_missing; with all three keys: applied | a manager starts under their OWN identity (gap 3) |
| sync answers, findings, submit | applied for the assigned inspector; findings are not readable back (gap 4); sync result is the source | same |
| POST /:id/review | no review key: 403 forbidden; own submission: 403 self_review_not_allowed | needs a review key |
| POST /:id/resubmit | assigned inspector only (DB) | DB decides |
| POST /:id/reassign | non-manager: 404 inspection_not_found (not 403) | 200 {inspectionId, inspectorMembershipId, revision}; own inspection 403 cannot_reassign_own_inspection; same inspector 409; approved 409 |
| POST /:id/reopen | 501 reopen_not_available (no DB function) | 501 |
| POST /v1/evidence/intents, confirm, discard, GET download | intent needs hse.evidence.upload, which is NOT one of the three keys: 403 forbidden (gap 2). All evidence routes are spec only until 068 | DB decides |
| GET /v1/schedules, /occurrences (DB 069) | 200 with the employee's own schedules only (RLS) | 200 all in the tenant |
| POST /v1/schedules | 403 forbidden | 201; inspector without the create key at the site: 422 inspector_no_site_access |
| POST /v1/schedules/:id/cancel, reassign, upgrade | 404 schedule_not_found (the DB hides it) | 200; own schedule reassign: 403 cannot_reassign_own_schedule |

Gaps, for DE or Mohamed (no code changed):
1. FIXED locally: the site read key shows ALL inspections at the site. GET /v1/inspections?mine=true now keeps only rows where inspectorId equals the token's verified user id (never taken from the request; inspectorId/userId params are 400). My Work must send mine=true. The review queue is not filtered by this. mine is not an access control.
2. hse.evidence.upload is not among the three keys. An employee with only those keys gets 403 on every evidence intent. DE to confirm whether the employee role holds it.
3. DECISION FOR MOHAMED, no new DB function: a manager cannot start or sync an inspection as another inspector: sync ops carry no inspector field (a caller naming one gets 400, tested). Work reaches an inspector only through schedules or reassign. Say so if "manager starts it for the inspector" is a wanted flow: it needs a DB function.
4. Findings: an inspector without findings.manage or read cannot read their own findings back (0 rows). The app keeps findings from the sync result.
5. The rejection name template_version_retired_or_missing is what DE returns for a missing permission (create key only). The UI should not say "template retired" without checking the keys.
6. Reassign by a non-manager is 404 (the DB hides the inspection), not 403. The UI cannot tell "not allowed" from "does not exist".
7. Sync returns HTTP 200 even when an op is rejected: the UI must read results[].status, not the HTTP code.
