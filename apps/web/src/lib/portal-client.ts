'use client';

import { send, type ClientResult } from './client-api';

export type PortalPurpose = 'manage_consent' | 'privacy_request' | 'grievance';

interface Stored {
  csrf: string;
  purpose: PortalPurpose;
  /** epoch ms; the cookie itself (HttpOnly) is the real session and expires at the same time. */
  expiresAt: number;
}

const key = (slug: string) => `dpdp_portal:${slug}`;

/**
 * The portal session cookie is HttpOnly and scoped to the API path, so the page cannot read it. The
 * CSRF token the server returns is kept for this tab only (sessionStorage) and sent on every write.
 */
export function saveSession(
  slug: string,
  s: { csrf: string; purpose: PortalPurpose; ttlSeconds: number },
) {
  const value: Stored = {
    csrf: s.csrf,
    purpose: s.purpose,
    expiresAt: Date.now() + s.ttlSeconds * 1000,
  };
  sessionStorage.setItem(key(slug), JSON.stringify(value));
}

export function loadSession(slug: string): Stored | null {
  try {
    const raw = sessionStorage.getItem(key(slug));
    const value = raw ? (JSON.parse(raw) as Stored) : null;
    if (!value || value.expiresAt <= Date.now()) return null;
    return value;
  } catch {
    return null;
  }
}

export function clearSession(slug: string) {
  sessionStorage.removeItem(key(slug));
}

/** Calls /api/v1/public/privacy-centres/{slug}/{path}; writes carry the CSRF token. */
export function portal<T>(
  method: 'GET' | 'POST',
  slug: string,
  path: string,
  body?: unknown,
): Promise<ClientResult<T>> {
  const csrf = loadSession(slug)?.csrf;
  return send<T>(
    method,
    `/api/v1/public/privacy-centres/${slug}/${path}`,
    body,
    method === 'GET' || !csrf ? undefined : { 'x-csrf-token': csrf },
  );
}
