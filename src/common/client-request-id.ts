import { createHash, randomUUID } from 'node:crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The `p_client_request_id` every idempotent platform RPC takes is a uuid. The header that carries it is not: it is
 * whatever the caller sent, and it can be absent, a word, or a uuid-shaped string from another client. Passing it
 * straight through made a perfectly good request fail inside Postgres with 22P02 (invalid input syntax for type uuid),
 * which the caller saw as a broken screen rather than a bad header.
 *
 * A key that is already a uuid is used as it is. Anything else is hashed to a stable uuid, so the same key still means
 * the same request on a retry, which is the only property idempotency needs. No key at all gets a fresh uuid: the call
 * was never going to be retried, and the database requires a value.
 */
export function clientRequestId(key?: string | null): string {
  const value = (key ?? '').trim();
  if (!value) return randomUUID();
  if (UUID.test(value)) return value.toLowerCase();
  const hex = createHash('sha256').update(value).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
