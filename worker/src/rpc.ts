/**
 * The ONLY database calls the Worker can make: the 6 api.evidence_worker_* functions of DE's drafts 084 and 085 (signatures read from the migration text).
 * The function name is taken from this fixed table, never from data, and the SQL is always `select api.<name>(<fixed casts>) as r` with bound parameters.
 */
export interface DbClient { query(text: string, params: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>; end(): Promise<void> }

const SIGNATURES = {
  evidence_worker_pending_scans: ['integer'],
  evidence_worker_report_scan: ['uuid', 'uuid', 'text', 'text', 'bigint', 'text', 'uuid', 'text'],
  evidence_worker_cleanup: ['boolean', 'integer'],
  evidence_worker_cleanup_done: ['uuid[]'],
  evidence_worker_quarantine: ['integer'],
  evidence_worker_quarantine_done: ['uuid[]'],
} as const;
export type WorkerRpc = keyof typeof SIGNATURES;
export const ALLOWED_RPCS = Object.keys(SIGNATURES) as WorkerRpc[];

/** Safe error: never the raw database text. Only a DB error NAME (lower-case words and underscores) or the SQLSTATE can pass. */
export class RpcError extends Error {
  constructor(public readonly rpc: string, public readonly name2: string) { super(`rpc_failed:${rpc}:${name2}`); this.name = 'RpcError'; }
}
export function safeDbName(e: unknown): string {
  const m = (e as { message?: unknown })?.message;
  if (typeof m === 'string' && /^[a-z][a-z0-9_]{2,60}$/.test(m)) return m;
  const c = (e as { code?: unknown })?.code;
  return typeof c === 'string' && /^[0-9A-Z]{5}$/.test(c) ? `sqlstate_${c}` : 'unknown_error';
}

export async function callRpc(db: DbClient, name: WorkerRpc, params: unknown[]): Promise<unknown> {
  const sig = (SIGNATURES as Record<string, readonly string[]>)[name];
  if (!sig || !Object.prototype.hasOwnProperty.call(SIGNATURES, name)) throw new RpcError(String(name), 'rpc_not_allowed');
  if (params.length !== sig.length) throw new RpcError(name, 'wrong_argument_count');
  const args = sig.map((t, i) => `$${i + 1}::${t}`).join(', ');
  try {
    const res = await db.query(`select api.${name}(${args}) as r`, params);
    return res.rows[0]?.r;
  } catch (e) { throw new RpcError(name, safeDbName(e)); }
}
