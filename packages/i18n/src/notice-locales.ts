/**
 * The locale contract for D2's versioned notices (notice_versions.locale) and anything else a Data
 * Principal reads in a tenant's language. See docs/ARCHITECTURE.md §5.13.
 *
 *   - A tenant's usable locales = its default locale + the languages it has enabled (tenant_languages
 *     with is_approved), each kept only while the PLATFORM still approves it.
 *   - A notice version may be created only in a usable locale (`assertNoticeLocale`), stored in canonical
 *     form (`normalizeLocale`).
 *   - A Data Principal is shown the PUBLISHED version in the negotiated locale
 *     (`noticeLocalesForDataPrincipal`), falling back to the tenant's default locale.
 */
import { DEFAULT_LOCALE, isPlatformApproved, normalizeLocale } from './languages.js';
import { negotiateLocale } from './negotiate.js';

export interface TenantLocaleSettings {
  /** tenant_profiles.default_locale (en-IN unless changed). */
  defaultLocale: string;
  /** tenant_languages.locale where is_approved (the tenant enabled it). */
  enabledLocales: readonly string[];
}

export type NoticeLocaleErrorCode =
  'invalid_locale' | 'language_not_available' | 'language_not_enabled';

export class NoticeLocaleError extends Error {
  constructor(
    readonly code: NoticeLocaleErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'NoticeLocaleError';
  }
}

/** The locales a tenant may publish in and show, default first. Never includes an unapproved language. */
export function usableTenantLocales(settings: TenantLocaleSettings): string[] {
  const out: string[] = [];
  for (const raw of [settings.defaultLocale, ...settings.enabledLocales]) {
    const tag = normalizeLocale(raw);
    if (tag && isPlatformApproved(tag) && !out.includes(tag)) out.push(tag);
  }
  if (out.length === 0) out.push(DEFAULT_LOCALE);
  return out;
}

/** Validates the locale of a new notice version and returns its canonical tag. Throws NoticeLocaleError. */
export function assertNoticeLocale(locale: string, settings: TenantLocaleSettings): string {
  const tag = normalizeLocale(locale);
  if (!tag) throw new NoticeLocaleError('invalid_locale', 'The locale is not a valid language tag');
  if (!isPlatformApproved(tag)) {
    throw new NoticeLocaleError(
      'language_not_available',
      'This language is not yet available on the platform',
    );
  }
  if (!usableTenantLocales(settings).includes(tag)) {
    throw new NoticeLocaleError(
      'language_not_enabled',
      'This language is not enabled for the workspace',
    );
  }
  return tag;
}

/**
 * Which published locale a Data Principal sees. `published` = locales that have a PUBLISHED version of
 * the notice. Returns null when nothing usable is published.
 */
export function noticeLocalesForDataPrincipal(
  settings: TenantLocaleSettings,
  published: readonly string[],
  request: { requested?: string | null; acceptLanguage?: string | null } = {},
): string | null {
  const usable = usableTenantLocales(settings);
  const offered = published
    .map((p) => normalizeLocale(p))
    .filter((p): p is string => !!p && usable.includes(p));
  if (offered.length === 0) return null;
  return negotiateLocale({
    offered,
    requested: request.requested,
    acceptLanguage: request.acceptLanguage,
    fallback: usable[0],
  });
}
