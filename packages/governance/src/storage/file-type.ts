/**
 * Upload validation: allowed types, size limit, safe display names, and content detection from
 * magic bytes. The client's content-type header and the file extension are never trusted on
 * their own: the detected type must agree with the extension. Deeper inspection (macros,
 * embedded content, malware) is the scanner's job. A file stays in quarantine until scanned CLEAN.
 */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const SNIFF_BYTES = 8192;

interface AllowedType {
  mime: string;
  extensions: readonly string[];
}

export const ALLOWED_TYPES: readonly AllowedType[] = [
  { mime: 'application/pdf', extensions: ['pdf'] },
  { mime: 'image/png', extensions: ['png'] },
  { mime: 'image/jpeg', extensions: ['jpg', 'jpeg'] },
  {
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    extensions: ['docx'],
  },
  {
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    extensions: ['xlsx'],
  },
  {
    mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    extensions: ['pptx'],
  },
  { mime: 'text/csv', extensions: ['csv'] },
  { mime: 'text/plain', extensions: ['txt'] },
];

export function extensionOf(fileName: string): string | null {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(fileName);
  return m ? m[1]!.toLowerCase() : null;
}

/** Keeps a display name only: drops any path, control characters and odd symbols. */
export function sanitizeFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? '';
  const cleaned = base
    .normalize('NFKC')
    .replace(/[^A-Za-z0-9._() -]/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/^[.\s]+/, '')
    .trim()
    .slice(0, 120);
  return cleaned || 'file';
}

const startsWith = (b: Uint8Array, sig: readonly number[]) => sig.every((v, i) => b[i] === v);

function isText(b: Uint8Array): boolean {
  if (b.length === 0) return false;
  if (b.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(b);
    return true;
  } catch {
    // A multi-byte character can be cut at the end of the sample: retry without the last 3 bytes.
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(b.subarray(0, Math.max(0, b.length - 3)));
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Returns the MIME type if the content matches an allowed type AND the extension agrees,
 * otherwise null. Office files are ZIP containers: they need an office extension, and a plain
 * .zip is never accepted.
 */
export function detectAllowedType(head: Uint8Array, fileName: string): string | null {
  const ext = extensionOf(fileName);
  if (!ext) return null;
  const allowed = ALLOWED_TYPES.find((t) => t.extensions.includes(ext));
  if (!allowed) return null;
  let matches: boolean;
  switch (allowed.mime) {
    case 'application/pdf':
      matches = startsWith(head, [0x25, 0x50, 0x44, 0x46, 0x2d]); // %PDF-
      break;
    case 'image/png':
      matches = startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      break;
    case 'image/jpeg':
      matches = startsWith(head, [0xff, 0xd8, 0xff]);
      break;
    case 'text/csv':
    case 'text/plain':
      matches = isText(head);
      break;
    default: // OOXML (docx, xlsx, pptx): a ZIP local file header
      matches = startsWith(head, [0x50, 0x4b, 0x03, 0x04]);
  }
  return matches ? allowed.mime : null;
}
