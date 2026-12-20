/**
 * The journey RPCs of the company workspace (database 202612150023_company_workspace_rpcs) answer a jsonb row -
 * `{"id":..., "code":..., "name":...}` - while the older api.* functions answer a bare scalar. A caller that demands one
 * shape turns a successful write into a 502 after the row is committed, and every retry writes another row, so the id is
 * read out of either shape and only a response that carries no id at all is a database_error.
 */
export function rpcId(value: unknown, key = 'id'): string | null {
  if (typeof value === 'string' && value.trim()) return value;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const candidate = (value as Record<string, unknown>)[key];
    if (typeof candidate === 'string' && candidate.trim()) return candidate;
  }
  return null;
}

/** Same idea for an id list: an array of ids, or a row carrying them under `key` / the snake_case spelling. */
export function rpcIdList(value: unknown, key: string): string[] | null {
  if (Array.isArray(value) && value.every((v) => typeof v === 'string')) return value as string[];
  if (value && typeof value === 'object') {
    const snake = key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
    for (const k of [key, snake]) {
      const candidate = (value as Record<string, unknown>)[k];
      if (Array.isArray(candidate) && candidate.every((v) => typeof v === 'string')) return candidate as string[];
    }
  }
  return null;
}
