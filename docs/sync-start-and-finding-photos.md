# Sync: the `start` op and finding photos (what the UI must send)

> See also: [api-contract-forms.md](api-contract-forms.md) (routes, errors, Evidence section), [plans/test-apply-060-067.md](plans/test-apply-060-067.md) (061 and 067 apply plan), [README.md](README.md) (index).

Source: DE's API_CONTRACT_060_067 (api.inspection_sync, DB 061 and 067). Not verified on TEST: 061 and 067 are not applied there yet. Route: POST /v1/inspections/sync, body `{ tenantId, ops: [...] }` (1 to 100 ops, applied in order).

## Common fields on every op
`clientOpId` (uuid, stable across retries, one per op), `op` ("start" | "answers" | "findings" | "submit"; send `op`, not `type`), `tenantId` (uuid), `inspectionId` (uuid, made on the device), `deviceNowAtSend` (ISO 8601 with Z or an offset, set when the request leaves; epoch numbers and zone-less strings are refused). `expectedRevision` (integer) on every op EXCEPT `start`.

## `start` op (creates the inspection on the server)
Fields: the common ones (no `expectedRevision`) plus `templateId` (uuid), `siteId` (uuid), `title` (text, up to 300).
- Send it first, in the same batch as the first answers op, whenever the inspection was created offline.
- Replay with the same `clientOpId` and same content returns the earlier result. The same `clientOpId` with different content is rejected `payload_mismatch`.
- Result (DE): `{"results":[{"status":"applied","version":1,"revision":1,"clientOpId":...,"inspectionId":...,"formVersionId":...}]}`. `version` is the FORM version number, `revision` is the INSPECTION revision. Use `revision` as `expectedRevision` of the next op.
- Chain in one run (DE): start gives revision 1, answers 2, findings 3, submit 4. So the batch is `[start, answers(expectedRevision 1), findings(2), submit(3)]` (each op's expectedRevision is the revision before it).
- Reject reasons seen in DE's tests: `site_access_lost`, `assignment_revoked`, `inspection_already_submitted`, `payload_mismatch`, `validation_failed`.
- A rejected op does not move the revision: the next op uses the same `expectedRevision`.
Because a rejection makes later ops fail with `previous_op_rejected`, show the FIRST rejected reason only.

## `findings` op
Fields: the common ones plus `findings: [{ id, questionId?, title, description?, priority, photoRefs? }]`, `removeFindingIds?: [uuid]`, `confirmHiddenQuestionIds?: [text]`.
UI finding -> sync finding:
| UI field | Sync field | Note |
|---|---|---|
| id | id | uuid |
| questionId | questionId | optional on the server; keep sending it |
| title | title | 1 to 200 characters |
| description (required in the UI) | description | optional on the server, up to 4000 |
| priority | priority | low, medium, high, critical (same names) |
| photos[] (objects with name, size, status) | photoRefs: string[] | at most 10 per finding; see below |
| photoName (old records) | photoRefs[0] | only if photos is empty |
| deleted flags | removeFindingIds | uuids of findings removed on the device |
A finding on a question hidden by a rule is rejected `validation_failed` with error code `finding_on_hidden_question` (and `question_id`), unless that question id is listed in `confirmHiddenQuestionIds`.

## photoRefs (DE's answer)
- `photoRefs` are plain text labels, 1 to 200 characters each, at most 10 per finding, stored in hse.findings.photo_refs.
- They are NOT checked for tenant, inspection or evidence ownership, and are NOT a download key. They prove nothing about a photo.
- Server proof of a photo is an hse.evidence_files row linked to the finding through evidence_create_intent (DB 068, being built, not on TEST).
- Working rule (DE's 068 design, pending Mohamed's confirmation): nothing joins photoRefs to evidence. The app matches a label to evidence by the client label stored in the evidence `original_name`. So the UI sends the same label in photoRefs that it uses as the file name when it creates the evidence intent.
- Until 068 exists the UI sends labels only, keeps blobs and upload status on the device, and must not show a photo as "uploaded" on the strength of a photoRef.
- The backend DTO also refuses a label outside 1 to 200 characters (400) before it reaches the DB.

## Limits clients meet (Backend limits are the ones that apply)
- Per request: at most 100 ops and, per findings op, at most 100 findings and 100 removals (Backend). The DB allows 200 of each, so the Backend limit is hit first; send smaller batches.
- Size: the JSON body limit is 1 MB. The Backend also refuses, BEFORE any database call, a request whose ops text (after the tenantId is added to every op) is over 900 KB: HTTP 413 `payload_too_large`. The DB has its own limit of 1,048,576 bytes and answers the same name; that is also mapped to 413. The client fixes it by sending fewer ops per request.
- Other 22023 answers from the DB (`ops_not_an_array`, `too_many_ops`) mean a Backend bug: logged on the server, 502 `database_error` for the client.
- Errors: 409 `inspection_revision_conflict` (whole request), 503 `busy_retry` with Retry-After 1 (retry once after a second), per-op rejections inside a 200.

## Not in this doc
reopen, schedules and evidence routes (spec only), the reply and return-rule fields (come with DB 062 api.inspection_resubmit(uuid,integer,text)).
