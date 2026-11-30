import { BadRequestException } from '@nestjs/common';

/** Opaque keyset cursor for the inspection list routes: the sort key (timestamp, or null) and the row id of the LAST row of the page. */
export type KeysetKind = 'list' | 'queue';
export interface KeysetPosition { t: string | null; i: string }

const TS = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = () => new BadRequestException({ code: 'invalid_cursor' });

export function encodeCursor(kind: KeysetKind, p: KeysetPosition): string {
  return Buffer.from(JSON.stringify({ k: kind === 'list' ? 'l' : 'q', t: p.t, i: p.i }), 'utf8').toString('base64url');
}

/** Strict: the values go into a PostgREST filter, so only a well-formed timestamp and uuid are ever accepted (anything else is 400 invalid_cursor, nothing reaches the DB). */
export function decodeCursor(kind: KeysetKind, raw: string): KeysetPosition {
  if (!/^[A-Za-z0-9_-]{1,400}$/.test(raw)) throw bad();
  let o: unknown;
  try { o = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')); } catch { throw bad(); }
  if (typeof o !== 'object' || o === null) throw bad();
  const { k, t, i } = o as { k?: unknown; t?: unknown; i?: unknown };
  if (k !== (kind === 'list' ? 'l' : 'q')) throw bad();
  if (typeof i !== 'string' || !UUID.test(i)) throw bad();
  if (t !== null && (typeof t !== 'string' || !TS.test(t))) throw bad();
  if (t === null && kind === 'list') throw bad();
  return { t: t as string | null, i };
}
