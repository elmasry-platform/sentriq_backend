# Evidence Pipeline, `photoRefs` & Malware Worker (`sentriq_backend`)

- **Finding `photoRefs` Verification (`F-BE-04`, PR #15 `f6ec341`)**:
  - `src/inspections/sync.service.ts`: `toDbOp` validates strict UUID syntax (`400 invalid_evidence_ref`) and per-finding uniqueness (`422 evidence_ref_duplicate`).
  - `verifyFindingPhotoRefs` batches ONE `this.pg.select('v_evidence', { workspaceId: 'eq.' + tenantId, id: 'in.(...)', select: 'id,workspaceId,status,linkedRecordType,linkedRecordId' }, token)` forwarding caller JWT before `inspection_sync`. Rejects missing/invisible rows, cross-tenant rows, `rejected`/`superseded` or non-`pending`/`confirmed` states (`422 evidence_ref_invalid`), unauthorized reads (`403 evidence_ownership_denied`), context mismatches (`linkedRecordType` / `linkedRecordId`), and maps timeouts to `504 DatabaseTimeoutException(false)`.
- **Evidence Worker (`worker/src/`) — Owner-Gated on C1/C2/C3 (PRs #17 & #19 OPEN)**:
  - Layer 1 (`worker/src/run.ts`, `src/evidence/content-signature.ts`): full-object magic byte & MIME consistency validation with ETag race detection (`normEtag`).
  - Layer 2 (`worker/src/scanner.ts`):
    - Fail-closed contract (`scanner_not_configured` refused at startup/before DB or Storage calls).
    - `ClamAvScanner`: direct TCP `zINSTREAM\0` protocol with size & abort timeout enforcement (`scanner_response_too_large` / `scanner_timeout`).
    - `HttpMalwareScanner` (hardened in PR #19 for `F-BE-06`): `readBoundedResponseText` checks `Content-Length` AND streams `res.body.getReader()` up to `MAX_RESPONSE_BYTES` (1024 B), canceling oversized chunked responses early (`scanner_response_too_large`), plus strict ambiguity check rejecting contradictory `{ verdict: 'clean', clean: false }` (`scanner_ambiguous_verdict`).
    - Strictly keeps `workerCalls.size === 6` matching `evidence_worker_*` RPCs (`check-db-contract.sql`).
