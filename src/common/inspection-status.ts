/**
 * The wire vocabulary for an inspection is the journey's three values: queued, in_progress, completed (CONTRACT §5.2,
 * SPEC §7.2). The database keeps the older values as a superset, so a row can still carry `submitted` or `approved`;
 * those two are the same state as `completed` on the wire and are mapped at the boundary, here, once. Nothing else is
 * rewritten: an unknown value passes through so a new database state stays visible instead of being mislabelled.
 */
const AS_COMPLETED = new Set(['submitted', 'approved']);

export function inspectionStatus(value: unknown): unknown {
  return typeof value === 'string' && AS_COMPLETED.has(value) ? 'completed' : value;
}

/** A row whose `status` is the inspection status, with the wire value applied and every other field untouched. */
export function withInspectionStatus<T>(row: T): T {
  if (!row || typeof row !== 'object' || !('status' in (row as Record<string, unknown>))) return row;
  const record = row as Record<string, unknown>;
  return { ...(row as object), status: inspectionStatus(record.status) } as T;
}

export function withInspectionStatuses<T>(rows: T[]): T[] {
  return rows.map(withInspectionStatus);
}
