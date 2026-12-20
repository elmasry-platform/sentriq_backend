/**
 * Reads one field from a PostgREST row that may carry it as snake_case (a plain view column) or camelCase (the aliases
 * the existing api views use). The API's own field names never depend on which one the database chose.
 */
export function pick<T = string>(row: Record<string, unknown> | null | undefined, ...keys: string[]): T | undefined {
  if (!row) return undefined;
  for (const key of keys) {
    const value = row[key];
    if (value !== undefined && value !== null) return value as T;
  }
  return undefined;
}

/** The same field, with null for an absent value: for response objects whose keys the contract fixes. */
export function field<T = string>(row: Record<string, unknown> | null | undefined, ...keys: string[]): T | null {
  const value = pick<T>(row, ...keys);
  return value === undefined ? null : value;
}

/** snake_case or kebab to camelCase, so one mapping covers `name_ar`, `name-ar` and `nameAr`. */
export function camelize(key: string): string {
  return key.replace(/[_-]([a-z0-9])/g, (_, c: string) => c.toUpperCase());
}

export function toCamelRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) out[camelize(k)] = v;
  return out;
}


/**
 * The row without the named keys. The response mappers use it to keep the payload to two shapes and only two: the
 * portal-era keys a client reads today, and the contracted journey keys added beside them. The raw snake_case journey
 * columns the view also returns are lifted into the contracted names and dropped here, so a response never carries the
 * same value under two spellings.
 */
export function withoutKeys(row: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const drop = new Set(keys);
  return Object.fromEntries(Object.entries(row).filter(([k]) => !drop.has(k)));
}
