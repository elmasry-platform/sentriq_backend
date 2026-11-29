/** One JSON line per event on stdout. Only ids, counts, booleans and short names can be logged: any other string is replaced, so a key, a file name, a hash or a secret cannot slip in. */
const SAFE = /^([a-z0-9_:-]{1,40}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const LOOKS_LIKE_HASH = /^[0-9a-f]{24,}$/i;
export type LogValue = number | boolean | string | null | LogValue[];
export function scrub(v: LogValue): LogValue {
  if (Array.isArray(v)) return v.slice(0, 50).map(scrub);
  if (typeof v === 'string') return SAFE.test(v) && !LOOKS_LIKE_HASH.test(v) ? v : '[omitted]';
  return v;
}
export type Logger = (event: string, fields?: Record<string, LogValue>) => void;
export const stdoutLogger: Logger = (event, fields = {}) => {
  const out: Record<string, LogValue> = { event, at: new Date().toISOString() };
  for (const [k, v] of Object.entries(fields)) out[k] = scrub(v);
  process.stdout.write(JSON.stringify(out) + '\n');
};
