/** Storage access with ONE credential (the Worker's own limited token, from env). Only get, move and delete, only in the two fixed buckets. Mocked tests only: not run against real Storage. */
export const EVIDENCE_BUCKET = 'sentriq-hse-evidence';
export const QUARANTINE_BUCKET = 'sentriq-hse-quarantine';
const BUCKETS = new Set([EVIDENCE_BUCKET, QUARANTINE_BUCKET]);
export interface StorageClient {
  /** Streams the object; the caller stops reading when it has enough. */
  read(bucket: string, key: string, signal: AbortSignal): Promise<{ etag: string | null; chunks: AsyncIterable<Uint8Array> }>;
  move(fromBucket: string, toBucket: string, key: string, signal: AbortSignal): Promise<void>;
  /** Missing object counts as deleted. */
  remove(bucket: string, key: string, signal: AbortSignal): Promise<void>;
}
export function validKey(k: unknown): k is string {
  // eslint-disable-next-line no-control-regex -- control chars are exactly what the key validator rejects
  return typeof k === 'string' && k.length > 0 && k.length <= 500 && !k.includes('..') && !k.startsWith('/') && !/[\u0000-\u001f]/.test(k);
}
const enc = (k: string) => k.split('/').map(encodeURIComponent).join('/');

export class HttpStorage implements StorageClient {
  constructor(private readonly baseUrl: string, private readonly token: string, private readonly fetchImpl: typeof fetch = fetch) {}
  private headers(extra: Record<string, string> = {}) { return { authorization: `Bearer ${this.token}`, ...extra }; }
  private check(bucket: string, key: string) { if (!BUCKETS.has(bucket) || !validKey(key)) throw new Error('storage_target_refused'); }
  async read(bucket: string, key: string, signal: AbortSignal): Promise<{ etag: string | null; chunks: AsyncIterable<Uint8Array> }> {
    this.check(bucket, key);
    const res = await this.fetchImpl(`${this.baseUrl}/storage/v1/object/authenticated/${encodeURIComponent(bucket)}/${enc(key)}`, { headers: this.headers(), signal });
    if (res.status === 401 || res.status === 403) throw new Error('storage_token_refused');
    if (!res.ok || !res.body) throw new Error(`storage_read_${res.status}`);
    const reader = res.body.getReader();
    return { etag: normEtag(res.headers.get('etag')), chunks: { async *[Symbol.asyncIterator]() { try { for (;;) { const { done, value } = await reader.read(); if (done) return; if (value) yield value; } } finally { await reader.cancel().catch(() => undefined); } } } };
  }
  async move(fromBucket: string, toBucket: string, key: string, signal: AbortSignal): Promise<void> {
    this.check(fromBucket, key); this.check(toBucket, key);
    const res = await this.fetchImpl(`${this.baseUrl}/storage/v1/object/move`, {
      method: 'POST', headers: this.headers({ 'content-type': 'application/json' }), signal,
      body: JSON.stringify({ bucketId: fromBucket, sourceKey: key, destinationBucket: toBucket, destinationKey: key }),
    });
    if (!res.ok) throw new Error(`storage_move_${res.status}`);
  }
  async remove(bucket: string, key: string, signal: AbortSignal): Promise<void> {
    this.check(bucket, key);
    const res = await this.fetchImpl(`${this.baseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${enc(key)}`, { method: 'DELETE', headers: this.headers(), signal });
    if (!res.ok && res.status !== 404) throw new Error(`storage_delete_${res.status}`);
  }
}

/** Strips the weak marker and quotes so the response header can be compared with the ETag the database listed. */
export function normEtag(v: string | null): string | null { if (v === null) return null; const t = v.trim().replace(/^W\//, '').replace(/^"|"$/g, ''); return t === '' ? null : t; }
