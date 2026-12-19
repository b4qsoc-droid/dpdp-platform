/**
 * Locale negotiation. One rule for the workspace UI and for Data Principal-facing content (notices):
 *
 *   1. the explicit choice (a cookie, a query parameter, a stored preference), if it is offered;
 *   2. otherwise the first `Accept-Language` entry (by q-value) that is offered, matching the full tag
 *      first and then the language alone (`hi` matches `hi-IN`);
 *   3. otherwise the fallback (the tenant's default locale, or `en-IN`).
 *
 * `offered` is always a list the caller has already restricted to what may be shown: for the UI the
 * platform-approved catalogues, for a notice the locales with a PUBLISHED version that the tenant has
 * enabled. Negotiation never widens it.
 */
import { DEFAULT_LOCALE, languageOf, normalizeLocale } from './languages.js';

export interface AcceptedLanguage {
  tag: string;
  q: number;
}

/** Parses an Accept-Language header. Malformed entries are skipped; `*` is ignored. At most 20 entries. */
export function parseAcceptLanguage(header: string | null | undefined): AcceptedLanguage[] {
  if (!header) return [];
  const out: AcceptedLanguage[] = [];
  for (const raw of header.slice(0, 512).split(',').slice(0, 20)) {
    const [range, ...params] = raw.trim().split(';');
    if (!range || range === '*') continue;
    let q = 1;
    for (const p of params) {
      const m = /^\s*q\s*=\s*([01](?:\.\d{0,3})?)\s*$/.exec(p);
      if (m) q = Number(m[1]);
    }
    if (!(q > 0)) continue;
    const tag = normalizeLocale(range) ?? normalizeLocale(range.split('-')[0] ?? '');
    if (tag) out.push({ tag, q });
  }
  // Array.prototype.sort is stable: entries with equal q keep the header's order.
  return out.sort((a, b) => b.q - a.q);
}

export interface NegotiateInput {
  /** What may be shown, e.g. ['en-IN']. Empty means only the fallback. */
  offered: readonly string[];
  /** An explicit choice (cookie / stored preference). Ignored unless offered. */
  requested?: string | null | undefined;
  acceptLanguage?: string | null | undefined;
  /** Used when nothing matches. Must itself be offered for the caller's use case; defaults to en-IN. */
  fallback?: string;
}

export function negotiateLocale(input: NegotiateInput): string {
  const offered = input.offered.map((l) => normalizeLocale(l)).filter((l): l is string => !!l);
  const fallback = normalizeLocale(input.fallback ?? DEFAULT_LOCALE) ?? DEFAULT_LOCALE;
  if (offered.length === 0) return fallback;
  const exact = (tag: string) => offered.find((o) => o === tag);
  const byLanguage = (tag: string) => offered.find((o) => languageOf(o) === languageOf(tag));

  const requested = input.requested ? normalizeLocale(input.requested) : null;
  if (requested) {
    const hit = exact(requested) ?? byLanguage(requested);
    if (hit) return hit;
  }
  for (const { tag } of parseAcceptLanguage(input.acceptLanguage)) {
    const hit = exact(tag) ?? byLanguage(tag);
    if (hit) return hit;
  }
  return exact(fallback) ?? offered[0]!;
}
