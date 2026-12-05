# Backend docs index

| Doc | What it covers |
|---|---|
| [api-contract-forms.md](api-contract-forms.md) | Routes, DTO rules, error names, route status against the database, and the Evidence section (spec only until 068 is applied and verified). |
| [sync-start-and-finding-photos.md](sync-start-and-finding-photos.md) | What the UI sends to POST /v1/inspections/sync: the `start` op, the revision chain, finding fields, photoRefs labels, request limits (413). Evidence rules are in the contract doc. |
| [ui-contract-types.ts](ui-contract-types.ts) | TypeScript request and response types per route for the UI to copy (forms, capabilities, sync, reviews). Read routes, evidence, schedules are not typed yet (no verified source). |
| [plans/test-apply-060-067.md](plans/test-apply-060-067.md) | DRAFT apply plan for migrations 060, 061, 062, 064, 067 on TEST (not approved, nothing applied). |
| [plans/test-apply-068-evidence.md](plans/test-apply-068-evidence.md) | DRAFT apply plan for 068 (evidence). Applies only after 060 to 067 are applied and checked. |
| [plans/pool-storm-risks.md](plans/pool-storm-risks.md) | What the connection-pool storm can do to an apply run and the stop condition. |

How they link: the sync doc says photoRefs are labels and points to the Evidence section of the contract doc for what proves a photo; the contract doc's route-status table lists which routes need which migration, and those migrations are the ones the plans apply. Plans are drafts: an apply needs the owner's approval and is never done from this repository's CI.
Plan files here are copies of the attached drafts; if a plan changes, update both.
| [role-audit.md](role-audit.md) | Route by route behaviour for the three-key employee and a manager acting for an inspector (mocked), with gaps. |
| [first-test-run.md](first-test-run.md) | Ordered checklist for the first run against TEST after 068 to 071 land (plan only, nothing run). |
| [proven-not-proven.md](proven-not-proven.md) | One page: what the Backend tests prove and what they do not. |
| [inspection-list-performance-handoff.md](inspection-list-performance-handoff.md) | Inspection List performance investigation, split-predicate vs single-OR vs offset benchmark evidence, authorization regression coverage, CI fixes, and Instinct handoff package. |
| [backend-remediation-handoff.md](backend-remediation-handoff.md) | Backend Remediation Sprint (3 Dec 2026): P0 list performance & unassigned draft visibility + RLS proposal, P1 site-aware authz, Forms/Reviews/Evidence contracts, BE-F-02 error mapping fix, sync +14/+15 proof, auth audit logging, P2 scheduling & CORS, read-only DB security audit, and separate frontend handoff. |
| [hse-readiness-remediation-handoff.md](hse-readiness-remediation-handoff.md) | HSE Readiness Remediation (4 Dec 2026): Baseline comparison against `54aa6a01`, frontend-backend contract audit, P0 draft visibility RLS proposal, P1 `evidence_object_changed` & `GET /v1/evidence/:id` (`api.evidence_get_status`) + `schedule_start_too_far`/`schedule_end_too_far` fixes, malware scanner & scheduler worker designs, and 45-object 7-tier DB contract verification. |


