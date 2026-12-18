/**
 * A `next` parameter may only send the visitor to a path inside this app. Anything else (another
 * host, a protocol-relative `//host`, a backslash trick, a scheme) is ignored.
 */
export function safeNext(value: string | string[] | undefined | null): string | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw || raw.length > 512) return null;
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return null;
  for (let i = 0; i < raw.length; i++) if (raw.charCodeAt(i) < 0x20) return null;
  return raw;
}
