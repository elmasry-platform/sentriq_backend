import { apiError } from './api-error';

/** CONTRACT.md §0: keyset paging only. `limit` is 1..100; `cursor` is opaque and carries the last row's sort value and id. */
export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 100;

export interface PageRequest {
  limit: number;
  cursor: { value: string; id: string } | null;
}

// eslint-disable-next-line no-control-regex -- the excluded range is the point of the validator
const VALUE = /^[^\u0000-\u001f\u007f]{1,200}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseLimit(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_LIMIT;
  const text = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  if (!/^\d{1,4}$/.test(text)) throw apiError('invalid_limit');
  const n = Number(text);
  if (n < 1 || n > MAX_LIMIT) throw apiError('invalid_limit');
  return n;
}

export function encodeCursor(value: string, id: string): string {
  return Buffer.from(JSON.stringify({ v: value, i: id }), 'utf8').toString('base64url');
}

export function decodeCursor(raw: unknown): { value: string; id: string } | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string' || !/^[A-Za-z0-9_-]{1,400}$/.test(raw)) throw apiError('invalid_cursor');
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw apiError('invalid_cursor');
  }
  if (!parsed || typeof parsed !== 'object') throw apiError('invalid_cursor');
  const { v, i } = parsed as { v?: unknown; i?: unknown };
  if (typeof v !== 'string' || !VALUE.test(v)) throw apiError('invalid_cursor');
  if (typeof i !== 'string' || !UUID.test(i)) throw apiError('invalid_cursor');
  return { value: v, id: i };
}

export function pageRequest(limit: unknown, cursor: unknown): PageRequest {
  return { limit: parseLimit(limit), cursor: decodeCursor(cursor) };
}

/**
 * The PostgREST `or=` filter that continues after the last row of the previous page: rows with a greater sort value,
 * plus rows with the same value and a greater id. Values are double-quoted for the logical tree, and a quote inside a
 * value is escaped, so a site name with a comma or a quote cannot break out of the filter.
 */
export function keysetFilter(column: string, cursor: { value: string; id: string } | null, dir: 'asc' | 'desc' = 'asc'): Record<string, string> {
  if (!cursor) return {};
  const op = dir === 'asc' ? 'gt' : 'lt';
  const quoted = `"${cursor.value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  return { or: `(${column}.${op}.${quoted},and(${column}.eq.${quoted},id.${op}.${cursor.id}))` };
}

/** The cursor for the next page, or null when this page is the last one. */
export function nextCursor<T extends Record<string, unknown>>(rows: T[], request: PageRequest, sortColumn: string): string | null {
  if (rows.length < request.limit) return null;
  const last = rows[rows.length - 1];
  const value = last?.[sortColumn];
  const id = last?.id;
  if (typeof value !== 'string' || typeof id !== 'string') return null;
  return encodeCursor(value, id);
}

/** CONTRACT.md §0 list envelope. */
export function listBody<T>(items: T[], next: string | null): { items: T[]; nextCursor: string | null } {
  return { items, nextCursor: next };
}
