import { canDownload, checkEvidenceName, checkEvidenceTotals, checkEvidenceUpload, evidenceExtension, normaliseEvidenceMime } from './evidence-check';
import { EVIDENCE_POLICY } from './policy';
const MB = 1024 * 1024;
describe('evidence policy', () => {
  it('accepts image at 10 MB, rejects above', () => {
    expect(checkEvidenceUpload({ mimeType: 'image/jpeg', bytes: 10 * MB }, [])).toBeNull();
    expect(checkEvidenceUpload({ mimeType: 'image/jpeg', bytes: 10 * MB + 1 }, [])).toBe('file_too_large');
  });
  it('accepts pdf at 25 MB, rejects above', () => {
    expect(checkEvidenceUpload({ mimeType: 'application/pdf', bytes: 25 * MB }, [])).toBeNull();
    expect(checkEvidenceUpload({ mimeType: 'application/pdf', bytes: 25 * MB + 1 }, [])).toBe('file_too_large');
  });
  it('rejects video and unsupported types', () => {
    expect(checkEvidenceUpload({ mimeType: 'video/mp4', bytes: 1 }, [])).toBe('video_not_allowed');
    expect(checkEvidenceUpload({ mimeType: 'application/zip', bytes: 1 }, [])).toBe('unsupported_type');
  });
  it('enforces 100 MB per submission', () => {
    const ex = [{ mimeType: 'application/pdf', bytes: 25 * MB }, { mimeType: 'application/pdf', bytes: 25 * MB }, { mimeType: 'application/pdf', bytes: 25 * MB }, { mimeType: 'application/pdf', bytes: 20 * MB }];
    expect(checkEvidenceUpload({ mimeType: 'application/pdf', bytes: 5 * MB }, ex)).toBeNull();
    expect(checkEvidenceUpload({ mimeType: 'application/pdf', bytes: 5 * MB + 1 }, ex)).toBe('submission_too_large');
  });
  it('downloads only when scan is clean', () => {
    expect(canDownload('clean')).toBe(true);
    for (const s of ['pending', 'quarantined', 'failed', '']) expect(canDownload(s)).toBe(false);
  });
  it('allowlist: photos jpeg, png; files pdf only; heic, heif, webp and office types are refused', () => {
    for (const t of ['image/jpeg', 'image/png', 'application/pdf']) expect(checkEvidenceUpload({ mimeType: t, bytes: 1 }, [])).toBeNull();
    for (const t of ['image/heic', 'image/heif', 'image/HEIC']) expect(checkEvidenceUpload({ mimeType: t, bytes: 1 }, [])).toBe('unsupported_type');
    for (const t of ['image/webp', 'image/svg+xml', 'text/csv', 'text/plain', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']) expect(checkEvidenceUpload({ mimeType: t, bytes: 1 }, [])).toBe('unsupported_type');
  });
  describe('totals per inspection (counts come from the DB; mocked numbers)', () => {
    it('4 x 25 MB pdf fit in 100 MB, the 5th (even 1 byte) does not', () => {
      expect(checkEvidenceTotals({ count: 3, bytes: 75 * MB }, 25 * MB)).toBeNull();
      expect(checkEvidenceTotals({ count: 4, bytes: 100 * MB }, 1)).toBe('evidence_inspection_bytes_exceeded');
      expect(checkEvidenceTotals({ count: 3, bytes: 75 * MB }, 25 * MB + 1)).toBe('evidence_inspection_bytes_exceeded');
    });
    it('file count uses the DB value when given; with no value the policy constant (20) is used', () => {
      expect(checkEvidenceTotals({ count: 19, bytes: 0, maxFiles: 20 }, 1)).toBeNull();
      expect(checkEvidenceTotals({ count: 20, bytes: 0, maxFiles: 20 }, 1)).toBe('evidence_inspection_full');
      expect(checkEvidenceTotals({ count: 20, bytes: 0 }, 1)).toBe('evidence_inspection_full');
      expect(checkEvidenceTotals({ count: 19, bytes: 0 }, 1)).toBeNull();
    });
    it('null limits from the DB mean no limit (an action target is never capped); only a missing value uses the policy constants, whose file count is 20', () => {
      expect(checkEvidenceTotals({ count: 500, bytes: 900 * MB, maxFiles: null, maxBytes: null }, 25 * MB)).toBeNull();
      expect(checkEvidenceTotals({ count: 0, bytes: 100 * MB, maxBytes: undefined }, 1)).toBe('evidence_inspection_bytes_exceeded');
      expect(checkEvidenceTotals({ count: 500, bytes: 0 }, 1)).toBe('evidence_inspection_full'); // missing value: policy constant 20
    });
    it('a DB maxBytes overrides the policy default; the count is checked before the bytes', () => {
      expect(checkEvidenceTotals({ count: 0, bytes: 5, maxBytes: 10 }, 6)).toBe('evidence_inspection_bytes_exceeded');
      expect(checkEvidenceTotals({ count: 1, bytes: 5, maxBytes: 10, maxFiles: 1 }, 6)).toBe('evidence_inspection_full');
    });
  });
  describe('name and mime (declared data only, never proof of content)', () => {
    const ok = (n: string, m: string) => checkEvidenceName(n, normaliseEvidenceMime(n, m));
    it('the five allowed extensions with their mime, any case, mime parameters ignored', () => {
      for (const [n, m] of [['a.jpg', 'image/jpeg'], ['a.JPEG', 'IMAGE/JPEG'], ['a.png', 'image/png'], ['a.pdf', 'application/pdf; charset=binary'], ['x.y.pdf', 'application/pdf']]) expect(ok(n, m)).toBeNull();
    });
    it('HEIC is closed: .heic and .heif names and image/heic and image/heif are refused whatever the name or declared type', () => {
      for (const t of ['image/heic', 'image/heif']) for (const n of ['a.heic', 'A.HEIC', 'a.heif', 'a.jpg', 'a.png', 'a.pdf']) expect({ n, t, r: checkEvidenceUpload({ mimeType: normaliseEvidenceMime(n, t), bytes: 1 }, []) }).toEqual({ n, t, r: 'unsupported_type' });
      for (const t of ['image/jpeg', 'image/png', 'application/pdf']) for (const n of ['a.heic', 'a.heif']) expect(ok(n, t)).toBe('evidence_type_not_allowed');
      expect(normaliseEvidenceMime('a.heic', 'image/heif')).toBe('image/heif');
    });
    it('maxFilesPerSubmission is 20 (one constant): the 21st file is too_many_files', () => {
      expect(EVIDENCE_POLICY.maxFilesPerSubmission).toBe(20);
      const ex = Array.from({ length: 20 }, () => ({ mimeType: 'image/jpeg', bytes: 1 }));
      expect(checkEvidenceUpload({ mimeType: 'image/jpeg', bytes: 1 }, ex.slice(0, 19))).toBeNull();
      expect(checkEvidenceUpload({ mimeType: 'image/jpeg', bytes: 1 }, ex)).toBe('too_many_files');
      expect(checkEvidenceTotals({ count: 20, bytes: 0 }, 1)).toBe('evidence_inspection_full');
      expect(checkEvidenceTotals({ count: 19, bytes: 0 }, 1)).toBeNull();
    });
    it('extension and mime must agree; unknown or missing extensions and bare dots are refused', () => {
      expect(ok('a.pdf', 'image/jpeg')).toBe('evidence_mime_mismatch');
      expect(ok('a.jpg', 'application/pdf')).toBe('evidence_mime_mismatch');
      expect(ok('a.jpg', '')).toBe('evidence_mime_mismatch');
      for (const n of ['a', '.jpg', '', 'a.webp', 'a.exe', 'a.zip', 'a.jpg.exe', 'a.']) expect(ok(n, 'image/jpeg')).toBe('evidence_type_not_allowed');
      expect(evidenceExtension(' a.JPG ')).toBe('jpg');
    });
  });
});
