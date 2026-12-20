/**
 * Display copy rules for the dashboard payloads (CONTRACT §6).
 *
 * Anything this API sends that a person reads must be bilingual (an `…En` and an `…Ar` field) or a stable key plus the
 * values the UI needs to compose the sentence. English prose in a single field is the defect these helpers remove: an
 * Arabic screen renders it inside Arabic text.
 *
 * The database's readiness steps already carry `titleEn/titleAr`, `detailEn/detailAr`, `ctaEn/ctaAr` and a `status`
 * key, so they pass through untouched. Two things are shaped here:
 *  - the intervention queue's due date gets a bucket, so the UI writes "overdue by 3 days" in the reader's language
 *    from `daysUntilDue` instead of receiving a formatted sentence;
 *  - the activity feed keeps the person the database resolved and loses the fields that are not copy for a screen.
 */

export type DueBucket = 'overdue' | 'today' | 'in_days';

/**
 * `api.hse_dashboard_overview` sends `daysUntilDue` (dueDate minus the dashboard's own asOfDate, negative when past
 * due). The bucket is computed here, once, so every client agrees on what "overdue" means. A row with no day count
 * gets no bucket rather than a guess.
 */
export function dueBucketOf(daysUntilDue: unknown): DueBucket | null {
  const days = typeof daysUntilDue === 'number' ? daysUntilDue : Number(daysUntilDue);
  if (daysUntilDue === null || daysUntilDue === undefined || Number.isNaN(days)) return null;
  if (days < 0) return 'overdue';
  if (days === 0) return 'today';
  return 'in_days';
}

/** One intervention-queue item: the row's own fields plus the bucket. Nothing formatted reaches the wire. */
function queueItem(item: Record<string, unknown>): Record<string, unknown> {
  // `dueLabel` is the field this API removed; a stale database build that still sends it must not reach a screen.
  const rest: Record<string, unknown> = { ...item };
  delete rest.dueLabel;
  return { ...rest, dueBucket: dueBucketOf(item.daysUntilDue) };
}

/**
 * One activity item. `actorName`, `actorInitials` and `actorRole` are the person the database resolved from
 * `audit.events.actor_person_id`, and all three are null when no person resolves: this API never substitutes the action
 * text for a name. What happened is `summaryEn`/`summaryAr`; `recordCode` is always null in the database and is dropped.
 */
function activityItem(item: Record<string, unknown>): Record<string, unknown> {
  return {
    id: item.id ?? null,
    timestamp: item.timestamp ?? null,
    actorName: item.actorName ?? null,
    actorInitials: item.actorInitials ?? null,
    actorRole: item.actorRole ?? null,
    category: item.category ?? null,
    summaryEn: item.summaryEn ?? null,
    summaryAr: item.summaryAr ?? item.summaryEn ?? null,
    targetRoute: item.targetRoute ?? null,
  };
}

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? (value.filter((v) => v && typeof v === 'object') as Record<string, unknown>[]) : [];
}

/** SPEC S02: readiness (already bilingual, passed through), site rollups, entitlements and the activity feed. */
export function companyHomeView(payload: Record<string, unknown>): Record<string, unknown> {
  return { ...payload, activity: list(payload.activity).map(activityItem) };
}

/** SPEC S09: metrics, pipeline, the intervention queue and the two charts. */
export function hseOverviewView(payload: Record<string, unknown>): Record<string, unknown> {
  return { ...payload, interventionQueue: list(payload.interventionQueue).map(queueItem) };
}
