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
 * An `…Ar` field the database filled with the same text as the English one is not Arabic, and printing it inside an
 * Arabic sentence is the defect this API refuses to pass on. Report it as absent instead, so the UI takes its own
 * fallback path deliberately. `api.v_company_access_rules.capability_label_ar` and `api.v_company_entitlements.name_ar`
 * are the two places the catalogue has no Arabic yet.
 */
export function arabicOnly<T>(ar: T, en: T): T | null {
  return ar === en ? null : ar;
}
