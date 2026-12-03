import { contentMatchesName, detectKind, isPdf } from './content-signature';

const b = (...a: number[]) => Uint8Array.from(a);
const asc = (s: string) => Array.from(s).map((c) => c.charCodeAt(0));
const ftyp = (brand: string) => Uint8Array.from([0, 0, 0, 24, ...asc('ftyp'), ...asc(brand), 0, 0, 0, 0, ...asc('mif1'), ...asc('heic')]); // a HEIC-style file, used only to show it is NOT recognised
const JPEG = b(0xff, 0xd8, 0xff, 0xe0, 0, 0x10);
const PNG = b(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0);
const PDF = Uint8Array.from(asc('%PDF-1.7\n'));

describe('content signatures (header check only; pure)', () => {
  it('recognises JPEG, PNG, PDF and nothing else (HEIC/ftyp is not recognised)', () => {
    expect([detectKind(JPEG), detectKind(PNG), detectKind(PDF)]).toEqual(['jpeg', 'png', 'pdf']);
    for (const x of ['heic', 'heix', 'hevc', 'mif1', 'avif']) expect(detectKind(ftyp(x))).toBeNull();
    for (const bad of [b(), b(0xff, 0xd8), b(0xff, 0xd8, 0x00, 0x00), b(0x89, 0x50, 0x4e, 0x47), Uint8Array.from(asc('MZ\x90\x00')), Uint8Array.from(asc('<html>')), Uint8Array.from(asc('%PDF-'))]) expect(detectKind(bad)).toBeNull();
  });
  it('PDF marker is accepted within the first 1024 bytes only and needs a digit after it', () => {
    const pad = (n: number) => Uint8Array.from([...Array(n).fill(0x20), ...asc('%PDF-1.4')]);
    expect(isPdf(pad(1019))).toBe(true); expect(isPdf(pad(1020))).toBe(false); expect(isPdf(Uint8Array.from(asc('%PDF-x')))).toBe(false);
  });
  it('name and content must agree; a renamed file does not pass; unknown or missing extensions fail', () => {
    expect(contentMatchesName('a.JPG', JPEG)).toBe(true); expect(contentMatchesName('a.jpeg', JPEG)).toBe(true); expect(contentMatchesName('a.png', PNG)).toBe(true);
    expect(contentMatchesName('a.pdf', PDF)).toBe(true);
    for (const [n, x] of [['a.png', JPEG], ['a.jpg', PNG], ['a.pdf', JPEG], ['a.heic', JPEG], ['a.jpg', ftyp('heic')], ['a.heif', ftyp('heic')], ['a', JPEG], ['.jpg', JPEG], ['a.exe', JPEG], ['a.heic', ftyp('mif1')], ['a.heif', ftyp('heic')]] as Array<[string, Uint8Array]>)
      expect({ n, ok: contentMatchesName(n, x) }).toEqual({ n, ok: false });
  });
});
