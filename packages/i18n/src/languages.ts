/**
 * The platform language registry (M35).
 *
 * A language is APPROVED only when the platform ships a reviewed translation of everything a Data
 * Principal or a workspace user reads in it: the UI message catalogue (apps/web/messages/<locale>.json)
 * and the platform's own fixed texts. The tenant's own notice texts are the tenant's to translate and
 * approve (D2's notice versions). Approving a language is a reviewed code change: flip `status` here
 * and add its catalogue, which the catalogue test then checks key for key against English.
 *
 * Phase 1 ships English only. The 22 languages of the Eighth Schedule to the Constitution are listed so
 * that tenants can see what is planned; they are NOT_YET_AVAILABLE and cannot be enabled. Names are
 * given in English only: the native names (and, for Kashmiri, Manipuri, Punjabi, Santali and Sindhi, the
 * script) are for the translation owner to confirm, not for engineering to guess.
 */

export type PlatformLanguageStatus = 'APPROVED' | 'NOT_YET_AVAILABLE';

export interface PlatformLanguage {
  /** BCP 47 tag used everywhere (tenant_languages.locale, notice_versions.locale). */
  locale: string;
  /** English name, for the settings list. */
  englishName: string;
  /** Listed in the Eighth Schedule to the Constitution of India. */
  eighthSchedule: boolean;
  status: PlatformLanguageStatus;
}

const planned = (locale: string, englishName: string): PlatformLanguage => ({
  locale,
  englishName,
  eighthSchedule: true,
  status: 'NOT_YET_AVAILABLE',
});

/** Ordered: approved first, then the Eighth Schedule languages alphabetically by English name. */
export const PLATFORM_LANGUAGES: readonly PlatformLanguage[] = Object.freeze([
  { locale: 'en-IN', englishName: 'English', eighthSchedule: false, status: 'APPROVED' },
  planned('as-IN', 'Assamese'),
  planned('bn-IN', 'Bengali'),
  planned('brx-IN', 'Bodo'),
  planned('doi-IN', 'Dogri'),
  planned('gu-IN', 'Gujarati'),
  planned('hi-IN', 'Hindi'),
  planned('kn-IN', 'Kannada'),
  planned('ks-IN', 'Kashmiri'),
  planned('kok-IN', 'Konkani'),
  planned('mai-IN', 'Maithili'),
  planned('ml-IN', 'Malayalam'),
  planned('mni-IN', 'Manipuri'),
  planned('mr-IN', 'Marathi'),
  planned('ne-IN', 'Nepali'),
  planned('or-IN', 'Odia'),
  planned('pa-IN', 'Punjabi'),
  planned('sa-IN', 'Sanskrit'),
  planned('sat-IN', 'Santali'),
  planned('sd-IN', 'Sindhi'),
  planned('ta-IN', 'Tamil'),
  planned('te-IN', 'Telugu'),
  planned('ur-IN', 'Urdu'),
]);

/** The locale every tenant starts with and every negotiation falls back to. */
export const DEFAULT_LOCALE = 'en-IN';

export function platformLanguage(locale: string): PlatformLanguage | null {
  const tag = normalizeLocale(locale);
  return tag ? (PLATFORM_LANGUAGES.find((l) => l.locale === tag) ?? null) : null;
}

/** True only for a locale the platform has approved (Phase 1: en-IN). */
export function isPlatformApproved(locale: string): boolean {
  return platformLanguage(locale)?.status === 'APPROVED';
}

export const approvedPlatformLocales = (): string[] =>
  PLATFORM_LANGUAGES.filter((l) => l.status === 'APPROVED').map((l) => l.locale);

// ---- Locale tags ---------------------------------------------------------------------------------

/**
 * The subset of BCP 47 the platform stores: language (2-3 letters), optional script (4 letters),
 * optional region (2 letters). The same pattern is a CHECK on tenant_languages.locale.
 */
export const LOCALE_PATTERN = /^[a-z]{2,3}(-[A-Z][a-z]{3})?(-[A-Z]{2})?$/;

/**
 * Canonical case for a tag (`EN-in` -> `en-IN`, `sat-olck-in` -> `sat-Olck-IN`), or null when it is
 * not in the stored subset. Never guesses a region.
 */
export function normalizeLocale(input: string): string | null {
  if (typeof input !== 'string' || input.length > 16) return null;
  const parts = input.trim().replace(/_/g, '-').split('-');
  if (parts.length === 0 || parts.length > 3) return null;
  const [lang, ...rest] = parts;
  const out = [lang!.toLowerCase()];
  for (const p of rest) {
    if (p.length === 4) out.push(p[0]!.toUpperCase() + p.slice(1).toLowerCase());
    else out.push(p.toUpperCase());
  }
  const tag = out.join('-');
  return LOCALE_PATTERN.test(tag) ? tag : null;
}

/** `en-IN` -> `en`. */
export const languageOf = (locale: string): string => locale.split('-')[0]!.toLowerCase();
