import { randomHex } from './random.js';
import type { ConsentMap } from './types.js';

type Win = Window & typeof globalThis;

export const SUBJECT_COOKIE = 'dpdp_sid';
export const CONSENT_KEY = 'dpdp_consent';
const ONE_YEAR = 31536000;

export function readCookies(win: Win): string[] {
  return win.document.cookie
    .split(';')
    .map((c) => c.trim().split('=')[0]!)
    .filter(Boolean);
}

function getCookie(win: Win, name: string): string | null {
  for (const part of win.document.cookie.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

/**
 * The anonymous subject: 128 random bits in a first-party essential cookie (dpdp_sid, SameSite=Lax,
 * Secure, 1 year). It is pseudonymous and per browser: a new browser or a cleared cookie is a new
 * subject. If cookies are unavailable the ref lives for this page view only.
 */
/** The SDK's own anonymous visitor id. The server treats exactly this form as anonymous. */
export const ANONYMOUS_REF = /^anon_[0-9a-f]{32}$/;

export function anonymousRef(win: Win): string {
  const existing = getCookie(win, SUBJECT_COOKIE);
  if (existing && ANONYMOUS_REF.test(existing)) return existing;
  const ref = `anon_${randomHex(win, 16)}`;
  const { protocol, hostname } = win.location;
  const secure = protocol === 'https:' || hostname === 'localhost' ? '; Secure' : '';
  win.document.cookie = `${SUBJECT_COOKIE}=${ref}; Max-Age=${ONE_YEAR}; Path=/; SameSite=Lax${secure}`;
  return ref;
}

/**
 * Short fingerprint of the subject ref (FNV-1a, 32 bit). It only tells "same subject as when this
 * choice was saved" from "another user on this browser"; the ref itself is never stored.
 */
export function fingerprint(ref: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < ref.length; i++) {
    h ^= ref.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16);
}

export interface Stored {
  v: 1;
  receipt_id: string;
  notice_version_id: string;
  fp: string;
  saved_at: string;
  decisions: ConsentMap;
}

export function loadStored(win: Win): Stored | null {
  try {
    const raw = win.localStorage.getItem(CONSENT_KEY);
    const s = raw ? (JSON.parse(raw) as Stored) : null;
    return s && s.v === 1 && s.decisions && typeof s.decisions === 'object' ? s : null;
  } catch {
    return null;
  }
}

export function saveStored(win: Win, s: Stored): void {
  try {
    win.localStorage.setItem(CONSENT_KEY, JSON.stringify(s));
  } catch {
    /* storage unavailable: the choice is still in the ledger and in memory */
  }
}
