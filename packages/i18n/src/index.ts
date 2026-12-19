/**
 * @dpdp/i18n (M35): languages and locales, shared by the web app, the API and D2's notice versions.
 * Pure functions and constants; no I/O. The contract for notice_versions.locale is in
 * docs/ARCHITECTURE.md §5.13.
 */
export {
  DEFAULT_LOCALE,
  LOCALE_PATTERN,
  PLATFORM_LANGUAGES,
  approvedPlatformLocales,
  isPlatformApproved,
  languageOf,
  normalizeLocale,
  platformLanguage,
  type PlatformLanguage,
  type PlatformLanguageStatus,
} from './languages.js';
export {
  negotiateLocale,
  parseAcceptLanguage,
  type AcceptedLanguage,
  type NegotiateInput,
} from './negotiate.js';
export {
  MissingMessageError,
  MissingValueError,
  compareCatalogues,
  createTranslator,
  flattenMessages,
  formatMessage,
  isCompleteTranslation,
  placeholdersOf,
  type CatalogueDiff,
  type MessageValues,
  type Messages,
  type Translator,
} from './catalogue.js';
export {
  NoticeLocaleError,
  assertNoticeLocale,
  noticeLocalesForDataPrincipal,
  usableTenantLocales,
  type NoticeLocaleErrorCode,
  type TenantLocaleSettings,
} from './notice-locales.js';
