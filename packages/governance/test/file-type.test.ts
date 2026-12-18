import { describe, expect, it } from 'vitest';
import { detectAllowedType, extensionOf, sanitizeFileName } from '../src/index.js';

const bytes = (...n: number[]) => new Uint8Array(n);
const text = (s: string) => new TextEncoder().encode(s);

describe('detectAllowedType', () => {
  it('accepts content that matches the extension', () => {
    expect(detectAllowedType(text('%PDF-1.7 ...'), 'policy.pdf')).toBe('application/pdf');
    expect(
      detectAllowedType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0), 'a.PNG'),
    ).toBe('image/png');
    expect(detectAllowedType(bytes(0xff, 0xd8, 0xff, 0xe0), 'photo.jpeg')).toBe('image/jpeg');
    expect(detectAllowedType(bytes(0x50, 0x4b, 0x03, 0x04, 1, 2), 'plan.docx')).toContain(
      'wordprocessingml',
    );
    expect(detectAllowedType(text('a,b\n1,2\n'), 'export.csv')).toBe('text/csv');
    expect(detectAllowedType(text('plain notes'), 'notes.txt')).toBe('text/plain');
  });

  it('refuses a disguised file: content and extension must agree', () => {
    expect(detectAllowedType(bytes(0x4d, 0x5a, 0x90, 0x00), 'invoice.pdf')).toBeNull(); // Windows exe
    expect(detectAllowedType(text('<script>alert(1)</script>'), 'x.pdf')).toBeNull();
    expect(
      detectAllowedType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), 'a.pdf'),
    ).toBeNull();
    expect(detectAllowedType(bytes(0x50, 0x4b, 0x03, 0x04), 'bundle.zip')).toBeNull(); // plain zip never
    expect(detectAllowedType(bytes(0x50, 0x4b, 0x03, 0x04), 'a.pdf')).toBeNull();
  });

  it('refuses unknown extensions, no extension, binary posing as text and empty files', () => {
    expect(detectAllowedType(text('hello'), 'script.js')).toBeNull();
    expect(detectAllowedType(text('hello'), 'README')).toBeNull();
    expect(detectAllowedType(bytes(0x61, 0x00, 0x62), 'bin.txt')).toBeNull();
    expect(detectAllowedType(new Uint8Array(), 'empty.txt')).toBeNull();
  });
});

describe('sanitizeFileName', () => {
  it('drops paths, control characters and odd symbols', () => {
    expect(sanitizeFileName('C:\\Users\\x\\..\\secret.pdf')).toBe('secret.pdf');
    expect(sanitizeFileName('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFileName('a<b>"c".pdf')).toBe('a_b__c_.pdf');
    expect(sanitizeFileName('  ..hidden.txt')).toBe('hidden.txt');
    expect(sanitizeFileName('x'.repeat(300) + '.pdf').length).toBeLessThanOrEqual(120);
    expect(sanitizeFileName('///')).toBe('file');
  });

  it('extensionOf reads the last extension in lower case', () => {
    expect(extensionOf('a.tar.PDF')).toBe('pdf');
    expect(extensionOf('noext')).toBeNull();
  });
});
