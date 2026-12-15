/**
 * Display copy rules for the dashboard payloads (CONTRACT §6).
 *
 * Anything this API sends that a person reads must be bilingual (an `…En` and an `…Ar` field) or a stable key plus the
 * values the UI needs to compose the sentence. English prose in a single field is the defect these helpers remove: an
 * Arabic screen renders it inside Arabic text.
 *
 * The database's own readiness steps already carry `titleEn/titleAr`, `detailEn/detailAr`, `ctaEn/ctaAr` and a `status`
 * key, so they pass through untouched. What did not: the intervention queue's `dueLabel` (an English sentence), and the
 * activity feed's `actorName`/`actorInitials`, which the database fills from the English action text rather than from a
 * person.
 */

export type DueBucket = 'overdue' | 'today' | 'in_days';

export interface DueView {
  /** The date the item is due, when the label could be resolved against the dashboard's own as-of date. */
  dueDate: string | null;
  /** overdue | today | in_days; null when the database sent a shape this API does not recognise. */
  dueBucket: DueBucket | null;
  /** Negative when overdue, 0 today, positive when still ahead. */
  dueInDays: number | null;
}

const OVERDUE = /^Overdue (\d+)d$/;
const TODAY = /^Due today$/;
const IN_DAYS = /^Due in (\d+)d$/;

function shiftDate(asOfDate: string | null, days: number): string | null {
  if (!asOfDate || !/^\d{4}-\d{2}-\d{2}$/.test(asOfDate)) return null;
  const at = new Date(`${asOfDate}T00:00:00Z`);
  if (Number.isNaN(at.getTime())) return null;
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

/**
 * `api.hse_dashboard_overview` sends one of three English sentences: `Overdue <n>d`, `Due today`, `Due in <n>d`. This
 * turns that into a bucket and a day count so the UI writes the sentence in the reader's language. The database PR is
 * asked to send `dueDate` itself; when it does, the parse here goes away and nothing else changes.
 */
export function dueOf(label: unknown, asOfDate: string | null): DueView {
  const text = typeof label === 'string' ? label.trim() : '';
  let bucket: DueBucket | null = null;
  let days: number | null = null;
  const overdue = OVERDUE.exec(text);
  const inDays = IN_DAYS.exec(text);
  if (overdue) {
    bucket = 'overdue';
    days = -Number(overdue[1]);
  } else if (TODAY.test(text)) {
    bucket = 'today';
    days = 0;
  } else if (inDays) {
    bucket = 'in_days';
    days = Number(inDays[1]);
  }
  return {
    dueDate: days === null ? null : shiftDate(asOfDate, days),
    dueBucket: bucket,
    dueInDays: days,
  };
}

/** One intervention-queue item: the row's own fields, the due bucket instead of the English sentence, and no label. */
function queueItem(item: Record<string, unknown>, asOfDate: string | null): Record<string, unknown> {
  const { dueLabel, ...rest } = item as { dueLabel?: unknown } & Record<string, unknown>;
  return { ...rest, ...dueOf(dueLabel, asOfDate) };
}

/**
 * One activity item. The database fills `actorName` with the English action text and derives `actorInitials` from it,
 * so neither is a person; the action itself is already bilingual in `summaryEn`/`summaryAr`. This API sends that pair
 * plus `actionEn`/`actionAr` and drops the two mislabelled fields and the always-null `recordCode`.
 */
function activityItem(item: Record<string, unknown>): Record<string, unknown> {
  const summaryEn = item.summaryEn ?? null;
  const summaryAr = item.summaryAr ?? item.summaryEn ?? null;
  return {
    id: item.id ?? null,
    timestamp: item.timestamp ?? null,
    category: item.category ?? null,
    summaryEn,
    summaryAr,
    actionEn: summaryEn,
    actionAr: summaryAr,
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
  const asOfDate = typeof payload.asOfDate === 'string' ? payload.asOfDate : null;
  return { ...payload, interventionQueue: list(payload.interventionQueue).map((item) => queueItem(item, asOfDate)) };
}
