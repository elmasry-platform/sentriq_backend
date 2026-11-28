import { canDownload, checkEvidenceName, checkEvidenceTotals, checkEvidenceUpload, evidenceExtension, normaliseEvidenceMime } from './evidence-check';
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
  it('matches the DB 068 allowlist: photos jpeg, png, heic; files pdf only; webp and office types are refused', () => {
    for (const t of ['image/jpeg', 'image/png', 'image/heic', 'application/pdf']) expect(checkEvidenceUpload({ mimeType: t, bytes: 1 }, [])).toBeNull();
    for (const t of ['image/webp', 'image/svg+xml', 'text/csv', 'text/plain', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']) expect(checkEvidenceUpload({ mimeType: t, bytes: 1 }, [])).toBe('unsupported_type');
  });
  describe('totals per inspection (counts come from the DB; mocked numbers)', () => {
    it('4 x 25 MB pdf fit in 100 MB, the 5th (even 1 byte) does not', () => {
      expect(checkEvidenceTotals({ count: 3, bytes: 75 * MB }, 25 * MB)).toBeNull();
      expect(checkEvidenceTotals({ count: 4, bytes: 100 * MB }, 1)).toBe('evidence_inspection_bytes_exceeded');
      expect(checkEvidenceTotals({ count: 3, bytes: 75 * MB }, 25 * MB + 1)).toBe('evidence_inspection_bytes_exceeded');
    });
    it('file count uses the DB value when given; with no value and no policy decision the count is not checked', () => {
      expect(checkEvidenceTotals({ count: 19, bytes: 0, maxFiles: 20 }, 1)).toBeNull();
      expect(checkEvidenceTotals({ count: 20, bytes: 0, maxFiles: 20 }, 1)).toBe('evidence_inspection_full');
      expect(checkEvidenceTotals({ count: 500, bytes: 0 }, 1)).toBeNull();
    });
    it('null limits from the DB mean no limit (an action target is never capped); only a missing value uses the policy constants, whose file count stays undefined', () => {
      expect(checkEvidenceTotals({ count: 500, bytes: 900 * MB, maxFiles: null, maxBytes: null }, 25 * MB)).toBeNull();
      expect(checkEvidenceTotals({ count: 0, bytes: 100 * MB, maxBytes: undefined }, 1)).toBe('evidence_inspection_bytes_exceeded');
      expect(checkEvidenceTotals({ count: 500, bytes: 0 }, 1)).toBeNull();
    });
    it('a DB maxBytes overrides the policy default; the count is checked before the bytes', () => {
      expect(checkEvidenceTotals({ count: 0, bytes: 5, maxBytes: 10 }, 6)).toBe('evidence_inspection_bytes_exceeded');
      expect(checkEvidenceTotals({ count: 1, bytes: 5, maxBytes: 10, maxFiles: 1 }, 6)).toBe('evidence_inspection_full');
    });
  });
  describe('name and mime (declared data only, never proof of content)', () => {
    const ok = (n: string, m: string) => checkEvidenceName(n, normaliseEvidenceMime(n, m));
    it('the five allowed extensions with their mime, any case, mime parameters ignored', () => {
      for (const [n, m] of [['a.jpg', 'image/jpeg'], ['a.JPEG', 'IMAGE/JPEG'], ['a.png', 'image/png'], ['A.HEIC', 'image/heic'], ['a.pdf', 'application/pdf; charset=binary'], ['x.y.pdf', 'application/pdf']]) expect(ok(n, m)).toBeNull();
    });
    it('image/heif is refused outright, for any name, including .heic (a name or a declared mime is not proof of content); image/heic only for .heic', () => {
      expect(normaliseEvidenceMime('a.heic', 'image/heif')).toBe('image/heif');
      expect(checkEvidenceUpload({ mimeType: 'image/heif', bytes: 1 }, [])).toBe('unsupported_type');
      expect(ok('a.heic', 'image/heif')).toBe('evidence_mime_mismatch');
      expect(ok('a.heif', 'image/heif')).toBe('evidence_type_not_allowed');
      expect(ok('a.heif', 'image/heic')).toBe('evidence_type_not_allowed');
      expect(ok('a.jpg', 'image/heif')).toBe('evidence_mime_mismatch');
      expect(ok('a.heic', 'image/heic')).toBeNull();
      expect(ok('a.jpg', 'image/heic')).toBe('evidence_mime_mismatch');
    });
    it('extension and mime must agree; unknown or missing extensions and bare dots are refused', () => {
      expect(ok('a.pdf', 'image/jpeg')).toBe('evidence_mime_mismatch');
      expect(ok('a.jpg', 'application/pdf')).toBe('evidence_mime_mismatch');
      expect(ok('a.heic', '')).toBe('evidence_mime_mismatch');
      for (const n of ['a', '.jpg', '', 'a.webp', 'a.exe', 'a.zip', 'a.jpg.exe', 'a.']) expect(ok(n, 'image/jpeg')).toBe('evidence_type_not_allowed');
      expect(evidenceExtension(' a.JPG ')).toBe('jpg');
    });
  });
});
