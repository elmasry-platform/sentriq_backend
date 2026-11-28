# Sync: the `start` op and finding photos (what the UI must send)

Source: DE's API_CONTRACT_060_067 (api.inspection_sync, DB 061 and 067). Not verified on TEST: 061 and 067 are not applied there yet. Route: POST /v1/inspections/sync, body `{ tenantId, ops: [...] }` (1 to 100 ops, applied in order).

## Common fields on every op
`clientOpId` (uuid, stable across retries, one per op), `op` ("start" | "answers" | "findings" | "submit"; send `op`, not `type`), `tenantId` (uuid), `inspectionId` (uuid, made on the device), `deviceNowAtSend` (ISO 8601 with Z or an offset, set when the request leaves; epoch numbers and zone-less strings are refused). `expectedRevision` (integer) on every op EXCEPT `start`.

## `start` op (creates the inspection on the server)
Fields: the common ones (no `expectedRevision`) plus `templateId` (uuid), `siteId` (uuid), `title` (text, up to 300).
- Send it first, in the same batch as the first answers op, whenever the inspection was created offline.
- Replay with the same `clientOpId` and same content returns the earlier result. The same `clientOpId` with different content is rejected `payload_mismatch`.
- The result carries `status` ("applied" or "rejected"), `clientOpId`, `inspectionId`, and `revision` when applied. Use that revision as `expectedRevision` of the next op. The exact first revision value is DE's to confirm (the contract sample shows no start result), so read it from the result, do not assume 0 or 1.
- Reject reasons seen in DE's tests: `site_access_lost`, `assignment_revoked`, `inspection_already_submitted`, `payload_mismatch`, `validation_failed`.
- A rejected op does not move the revision: the next op uses the same `expectedRevision`.
Suggested batch: `[start, answers(expectedRevision = r), findings(r+1), submit(r+2)]`, where r is the revision after start. Because a rejection makes later ops fail with `previous_op_rejected`, show the FIRST rejected reason only.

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

## photoRefs: what is known and what is not
- `photoRefs` is a list of text strings, 10 at most. DB 067 stores them in hse.findings.photo_refs. DE's tests use file-name-like strings ("a.jpg").
- NOT defined yet: whether a ref must be an evidence id from the evidence upload flow. That flow (create_intent, confirm, get_download) has no DB function, so the backend routes are spec only. Until DE says what a ref must be, the UI should send photoRefs only with the strings DE defines, and keep photo blobs and their upload status on the device. Do NOT send local file names or device paths as refs in a real build without DE's OK.
- Open question for DE: after the evidence flow exists, is a ref the evidence id (uuid as text), and does sync check that the evidence belongs to the same tenant and inspection?

## Not in this doc
reopen, schedules and evidence routes (spec only), the reply and return-rule fields (come with DB 062 api.inspection_resubmit(uuid,integer,text)).
