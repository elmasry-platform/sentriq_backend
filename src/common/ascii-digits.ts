import { Transform } from 'class-transformer';

/** Arabic-Indic (U+0660..0669) and Eastern/Persian (U+06F0..06F9) digits to ASCII 0-9. Nothing else is touched. */
export function asciiDigits(s: string): string {
  return s.replace(/[\u0660-\u0669]/g, (c) => String(c.charCodeAt(0) - 0x0660)).replace(/[\u06F0-\u06F9]/g, (c) => String(c.charCodeAt(0) - 0x06F0));
}

/** Whole number from a number or a digit string in any of the two digit sets. Anything else is returned unchanged so the validator refuses it (400). */
export function toAsciiInt(v: unknown): unknown {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string') return v;
  const a = asciiDigits(v.trim());
  return /^-?\d{1,15}$/.test(a) ? Number(a) : v;
}

/** Date string with its digits turned to ASCII. The shape (YYYY-MM-DD) is still checked by the validator; separators are not rewritten. */
export function toAsciiDate(v: unknown): unknown {
  return typeof v === 'string' ? asciiDigits(v.trim()) : v;
}

/** Edge normalisers for NUMBER and DATE fields the Backend itself validates. Never use on free text (titles, replies, answers). Typed answers are the DB's (DE). */
export const AsciiInt = () => Transform(({ value }) => toAsciiInt(value));
export const AsciiDate = () => Transform(({ value }) => toAsciiDate(value));
