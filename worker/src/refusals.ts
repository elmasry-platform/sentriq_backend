import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { RefusalStore } from './run';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A small JSON file of evidence ids and counts (no other data). One host only, like the run lock. A missing or damaged file counts as empty. */
export function fileRefusalStore(path: string): RefusalStore {
  return {
    load() { try { const j = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>; const out: Record<string, number> = {}; for (const [k, v] of Object.entries(j)) if (UUID.test(k) && Number.isSafeInteger(v) && (v as number) > 0) out[k] = v as number; return out; } catch { return {}; } },
    save(r) { const t = `${path}.tmp`; writeFileSync(t, JSON.stringify(r), { mode: 0o600 }); renameSync(t, path); },
  };
}
