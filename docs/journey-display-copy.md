# Display copy on the new journey surface

The rule: **any field this API sends that a person reads is either bilingual (`…En` and `…Ar` pairs) or a stable key plus
the values the UI needs to compose the sentence.** Formatted English prose in a single field is a defect, because an
Arabic screen renders it inside Arabic text.

This file is the audit of every response on the new surface, what changed, and the places that deliberately stay as they
are.

## What changed

### 1. The HSE overview's intervention queue (CONTRACT §6 shape change)

`interventionQueue[]` used to carry `dueLabel`, an English sentence the database formatted (`Overdue 9d`, `Due today`,
`Due in 3d`). The database now sends the facts instead, and the route adds the one derived value:

| Field | Source | Meaning |
|---|---|---|
| `dueDate` | database | the date the item is due, resolved against the dashboard's own `asOfDate` |
| `daysUntilDue` | database | `dueDate` minus that same `asOfDate`: negative when past due, 0 today |
| `dueBucket` | this API | `overdue` (negative), `today` (0), `in_days` (positive); null when there is no day count |

The bucket is computed in one place (`dueBucketOf` in `src/reports/display.ts`) so every client agrees on what "overdue"
means, and the UI writes the sentence in the reader's language. `dueLabel` is gone from the wire, and this API no longer
parses any English text to get a date.

**Known limit, reported by the database:** an overdue action cannot be staged through the public surface, because action
create refuses a past due date and the update guard refuses moving a due date backwards. A negative `daysUntilDue` is
therefore unproven end to end; the negative branch of the bucket is covered by unit tests only.

### 2. Company Home's activity feed

The feed used to fill `actorName` with the English action text and derive `actorInitials` from it, so neither field was a
person. The database now resolves the actor from `audit.events.actor_person_id` (falling back to the membership, then the
user id) and sends `actorName`, `actorInitials` and `actorRole`. Each item is:

`{ id, timestamp, actorName, actorInitials, actorRole, category, summaryEn, summaryAr, targetRoute }`

All three actor fields are null when no person resolves, and this API leaves them null: it never substitutes the action
text for a name. What happened is the bilingual `summaryEn`/`summaryAr` pair. The always-null `recordCode` is dropped.

### 3. `GET /v1/reports/definitions`

Every phrase was English-only. Each item now carries `labelEn`, `labelAr`, `numeratorEn`, `numeratorAr`,
`denominatorEn`, `denominatorAr`, `roundingEn`, `roundingAr` plus `metricKey` and `source`. `source` stays a table name
because it is an identifier, not copy.

### 4. Capability and module names: the Arabic name is the label, the key is the identifier

The rule from the product side: a screen that shows a capability to an administrator shows a comprehensible Arabic name
tied to the key, never the raw key alone. The key stays in the payload as the identifier.

| Where | Fields |
|---|---|
| `GET /v1/company/access-rules` (and the rule update) | `capabilityKey` (identifier), `capabilityLabel` (English name), `capabilityLabelAr` (Arabic name) |
| `GET /v1/company/entitlements` | `moduleKey` (identifier), `name` (English), `nameAr` (Arabic) |
| `GET /v1/company/exceptions` | `capabilityName` (identifier), `capabilityNameAr` (Arabic name) |

All three Arabic fields are passed straight through from the database, which now takes them from the catalogue:
`api.v_company_access_rules.capability_label_ar` is `iam.permission_catalog.label_ar`,
`api.v_company_entitlements.name_ar` is `core.modules.label_ar`, and
`api.v_superadmin_exceptions.capability_name_ar` is the stored name or, when the row has none, the catalogue's at read
time. `label_ar` is `NOT NULL` on `iam.permission_catalog`, `core.modules` and `core.features` (migration
`202612150030_capability_arabic_labels`), so a new key cannot arrive English-only.

**A missing Arabic name is now a catalogue bug, not an expected state.** This API no longer nulls an Arabic field that
happens to match the English text, and it no longer treats "no Arabic yet" as normal. If one of these three fields comes
back null, something upstream is wrong: the row is missing its `label_ar`, which the `NOT NULL` constraint forbids, or a
stale view is still selecting the English label. The UI's fallback to the key (`capabilityKey`, `moduleKey`,
`capabilityName`) stays in place as a last resort, but it should never be the normal path, and a null should be reported
rather than styled around.

## Unchanged, and why

| Response | Why it already satisfies the rule |
|---|---|
| Company Home `readiness.steps` | The database sends `titleEn/titleAr`, `detailEn/detailAr`, `ctaEn/ctaAr`, a `status` key (`complete`, `action_needed`, `in_progress`), `key` and `route`. Nothing English-only. The Arabic screen shows English only if the client reads the `…En` fields. |
| Company Home `activity[].actorRole` | A membership role key (`company_superadmin`, `hse_reviewer`, ...), which the UI names. |
| Capability names (access rules, exceptions) | A bilingual pair plus the key as identifier, per section 4. |
| Company Home `siteRollups` | Counts, percentages and the site's own `code`/`name`. The sentence a panel shows ("3 sites recorded") is the client's to compose from `peopleCount`, `orgUnitLinkCount` and the other counts; no such sentence exists in this payload. |
| `charts` | Week starts, counts, site names and `belowTarget`. Labels are the UI's. |
| `pipeline.stages` | `key` plus `count`. |
| Structure, library and forms responses | `name/nameAr`, `description/descriptionAr`, `titleEn/titleAr`, `summaryEn/summaryAr`, `typicalUsersEn/Ar`, `promptEn/promptAr`, `sectionTitleEn/sectionTitleAr` come from tenant-entered or seeded bilingual columns. |
| Statuses, roles, priorities, severities, types | Stable keys by design (`in_progress`, `company_superadmin`, `critical`, `contractor_worker`, ...), which is the "key plus values" half of the rule. |
| `lastActionEn` / `lastActionAr` (operators) | Already a bilingual pair. |
| Dates and timestamps | ISO values, formatted by the UI. |

## The one deliberate exception: the CSV header row

`GET /v1/reports/{dataset}.csv` keeps SPEC S22's column names (`TenantCode`, `InspectionCode`, `FormRevision`,
`InDueStartedCohort`, ...). They are an export contract: spreadsheets and imports join on those exact headers, S22 fixes
their order and spelling, and a bilingual or Arabic header row would break every parser and the contract. The Arabic
labels for those columns belong on the screen that offers the download, not in the file.

If the user wants Arabic headers in the file itself, that is a SPEC S22 change, and the shape to discuss is a second
optional row or a per-locale column set, not a silent rename.
