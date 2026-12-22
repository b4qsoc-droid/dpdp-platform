/** 128 bits (or n bytes) from crypto.getRandomValues, hex encoded. Matches ^[A-Za-z0-9_-]{16,64}$. */
export function randomHex(win: Window & typeof globalThis, bytes = 16): string {
  const buf = new Uint8Array(bytes);
  win.crypto.getRandomValues(buf);
  let out = '';
  for (let i = 0; i < buf.length; i++) out += (buf[i]! + 0x100).toString(16).slice(1);
  return out;
}
