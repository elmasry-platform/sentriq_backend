/**
 * HEADER CHECK ONLY. These functions look at the first bytes of a stored object and say whether they match the format the file name claims.
 * - It is NOT a virus scan and does not prove the whole file is valid, complete or harmless (a file can start like a JPEG and carry anything after it).
 * - It is NOT enforceable by the Backend alone: api.evidence_confirm is executable by authenticated users, so a client can skip the Backend. The real gate is the DB scan path
 *   (scan_state clean, scan_detected_mime), written only by api.evidence_report_scan, which is service_role only. The Backend has no service key and cannot record "clean".
 * Pure functions: no I/O, no throwing on bad input (bad input gives null / false). Fail closed: anything not positively recognised is a mismatch.
 */
export type DetectedKind = 'jpeg' | 'png' | 'pdf' | 'heic';
export const PREFIX_BYTES = 4096;
/** DEFAULT ONLY, NOT DECIDED by the owner. 'mif1' (generic HEIF, also used by AVIF) and 'msf1' are left out on purpose; the list is a parameter. */
export const DEFAULT_HEIC_BRANDS: readonly string[] = ['heic', 'heix', 'hevc', 'hevx'];
const EXT_KIND: Record<string, DetectedKind> = { jpg: 'jpeg', jpeg: 'jpeg', png: 'png', heic: 'heic', pdf: 'pdf' };

const ascii = (b: Uint8Array, from: number, to: number): string => { let s = ''; for (let i = from; i < to; i++) s += String.fromCharCode(b[i]); return s; };
const u32 = (b: Uint8Array, at: number): number => ((b[at] * 0x1000000) + (b[at + 1] << 16) + (b[at + 2] << 8) + b[at + 3]);

export function isJpeg(b: Uint8Array): boolean { return b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff; }
export function isPng(b: Uint8Array): boolean { const m = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]; return b.length >= 8 && m.every((v, i) => b[i] === v); }
/** "%PDF-" within the first 1024 bytes (the PDF rule), followed by a digit. */
export function isPdf(b: Uint8Array): boolean {
  const end = Math.min(b.length, 1024) - 5;
  for (let i = 0; i <= end; i++) if (b[i] === 0x25 && ascii(b, i, i + 5) === '%PDF-' && i + 5 < b.length && b[i + 5] >= 0x30 && b[i + 5] <= 0x39) return true;
  return false;
}
/** ISO-BMFF: the first box must be 'ftyp', sized (not 0, 64-bit size accepted), fully inside the bytes given, with a 4-byte aligned brand list; the MAJOR brand must be in `brands`. */
export function isHeic(b: Uint8Array, brands: readonly string[] = DEFAULT_HEIC_BRANDS): boolean {
  if (b.length < 16 || ascii(b, 4, 8) !== 'ftyp') return false;
  let size = u32(b, 0); let head = 8;
  if (size === 1) { if (b.length < 24 || u32(b, 8) !== 0) return false; size = u32(b, 12); head = 16; }
  if (size === 0 || size < head + 8 || size > b.length || (size - head - 8) % 4 !== 0) return false;
  return brands.includes(ascii(b, head, head + 4));
}
export function detectKind(b: Uint8Array, brands: readonly string[] = DEFAULT_HEIC_BRANDS): DetectedKind | null {
  if (isJpeg(b)) return 'jpeg'; if (isPng(b)) return 'png'; if (isPdf(b)) return 'pdf'; if (isHeic(b, brands)) return 'heic'; return null;
}
/** True only when the bytes are positively recognised AND the kind is the one the file name's extension names. */
export function contentMatchesName(fileName: string, b: Uint8Array, brands: readonly string[] = DEFAULT_HEIC_BRANDS): boolean {
  const parts = fileName.trim().split('.');
  if (parts.length < 2 || parts[0] === '') return false;
  const want = EXT_KIND[parts[parts.length - 1].toLowerCase()];
  return want !== undefined && detectKind(b, brands) === want;
}
