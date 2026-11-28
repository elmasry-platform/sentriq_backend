import { EVIDENCE_POLICY as P } from './policy';

export type EvidenceReject = 'evidence_type_not_allowed' | 'evidence_mime_mismatch' | 'unsupported_type' | 'video_not_allowed' | 'file_too_large' | 'submission_too_large' | 'too_many_files' | 'not_scanned_clean';
export interface EvidenceMeta { mimeType: string; bytes: number }

export function checkEvidenceUpload(f: EvidenceMeta, existing: EvidenceMeta[]): EvidenceReject | null {
  if (f.mimeType.startsWith('video/') && !P.allowVideo) return 'video_not_allowed';
  const isImg = (P.imageTypes as readonly string[]).includes(f.mimeType);
  const isFile = (P.fileTypes as readonly string[]).includes(f.mimeType);
  if (!isImg && !isFile) return 'unsupported_type';
  if (f.bytes > (isImg ? P.maxImageBytes : P.maxFileBytes)) return 'file_too_large';
  if (P.maxFilesPerSubmission !== undefined && existing.length + 1 > P.maxFilesPerSubmission) return 'too_many_files';
  if (existing.reduce((s, e) => s + e.bytes, f.bytes) > P.maxPerSubmissionBytes) return 'submission_too_large';
  return null;
}
/** Evidence is downloadable only once scan_status is clean (quarantined until then). */
export function canDownload(scanStatus: string): boolean { return scanStatus === P.downloadRequiresScanStatus; }

/**
 * Declared-data checks only. The Backend never receives file bytes (the client uploads to Storage), so NOTHING here proves a file really is a JPEG, PNG,
 * HEIC or PDF. Real content proof is the DB scan path (scan_detected_mime, evidence_content_mismatch at confirm), which needs a scanner that does not exist yet.
 * Allowed extensions jpg, jpeg, png, heic, pdf (no .heif name); the mime must match the extension EXACTLY. image/heif is refused outright: a .heic name or a client-declared
 * mime is not proof of content, and no content check exists yet (owner, Telegram 32580880, relayed by the parent). Note: the DB 068 draft still maps heif to heic; that is DE's file.
 */
const EXT_MIME: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', pdf: 'application/pdf' };

export function evidenceExtension(fileName: string): string | null {
  const parts = fileName.trim().split('.');
  if (parts.length < 2 || parts[0] === '') return null;
  return parts[parts.length - 1].toLowerCase();
}
/** Lower-case and drop parameters (";..."). No other rewriting: image/heif is NOT turned into image/heic. */
export function normaliseEvidenceMime(_fileName: string, mimeType: string): string {
  return mimeType.split(';')[0].trim().toLowerCase();
}
/** Name rules (run after the mime and size checks, on the normalised mime). */
export function checkEvidenceName(fileName: string, normalisedMime: string): EvidenceReject | null {
  const ext = evidenceExtension(fileName);
  if (!ext || !(ext in EXT_MIME)) return 'evidence_type_not_allowed';
  return EXT_MIME[ext] === normalisedMime ? null : 'evidence_mime_mismatch';
}

export interface EvidenceUsage { count: number; bytes: number; maxFiles?: number | null; maxBytes?: number | null }
/** Totals for ONE inspection (its own evidence plus its findings'), counted by the DB (draft api.evidence_usage). Early, friendly rejection only: the DB trigger stays the race-safe authority. */
export function checkEvidenceTotals(u: EvidenceUsage, addBytes: number): 'evidence_inspection_full' | 'evidence_inspection_bytes_exceeded' | null {
  // null from the DB = no limit for this target (action, follow-up). Only a MISSING value (undefined) falls back to the policy constants.
  const maxFiles = u.maxFiles === undefined ? P.maxFilesPerSubmission : u.maxFiles;
  if (maxFiles !== undefined && maxFiles !== null && u.count + 1 > maxFiles) return 'evidence_inspection_full';
  const maxBytes = u.maxBytes === undefined ? P.maxPerSubmissionBytes : u.maxBytes;
  if (maxBytes !== null && u.bytes + addBytes > maxBytes) return 'evidence_inspection_bytes_exceeded';
  return null;
}
