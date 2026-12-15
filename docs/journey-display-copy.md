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

### 4. Arabic fields the catalogue filled with English

`api.v_company_access_rules.capability_label_ar`, `api.v_company_entitlements.name_ar` and
`iam.superadmin_exceptions.capability_name_ar` repeat the English text when the catalogue has no Arabic. This API now
reports those three as `null` (`arabicOnly` in `src/common/row.ts`) instead of passing English off as Arabic, so the UI
takes its own fallback path deliberately.

Database follow-up: the permission catalogue and the module list need Arabic labels. Until they have them, the UI should
fall back to the stable key (`capabilityKey`, `moduleKey`, `capabilityName`), which is always present.

## Unchanged, and why

| Response | Why it already satisfies the rule |
|---|---|
| Company Home `readiness.steps` | The database sends `titleEn/titleAr`, `detailEn/detailAr`, `ctaEn/ctaAr`, a `status` key (`complete`, `action_needed`, `in_progress`), `key` and `route`. Nothing English-only. The Arabic screen shows English only if the client reads the `…En` fields. |
| Company Home `activity[].actorRole` | A membership role key (`company_superadmin`, `hse_reviewer`, ...), which the UI names. |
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
