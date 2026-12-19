import { describe, expect, it } from 'vitest';
import type { NoticeLocaleError } from '../src/index.js';
import {
  DEFAULT_LOCALE,
  MissingMessageError,
  MissingValueError,
  PLATFORM_LANGUAGES,
  approvedPlatformLocales,
  assertNoticeLocale,
  compareCatalogues,
  createTranslator,
  flattenMessages,
  isCompleteTranslation,
  isPlatformApproved,
  negotiateLocale,
  normalizeLocale,
  noticeLocalesForDataPrincipal,
  parseAcceptLanguage,
  usableTenantLocales,
} from '../src/index.js';

describe('platform language registry', () => {
  it('ships English as the only approved language', () => {
    expect(approvedPlatformLocales()).toEqual(['en-IN']);
    expect(DEFAULT_LOCALE).toBe('en-IN');
  });

  it('lists the 22 Eighth Schedule languages, none of them available yet', () => {
    const scheduled = PLATFORM_LANGUAGES.filter((l) => l.eighthSchedule);
    expect(scheduled).toHaveLength(22);
    expect(scheduled.every((l) => l.status === 'NOT_YET_AVAILABLE')).toBe(true);
    expect(new Set(PLATFORM_LANGUAGES.map((l) => l.locale)).size).toBe(PLATFORM_LANGUAGES.length);
    for (const l of PLATFORM_LANGUAGES) expect(normalizeLocale(l.locale)).toBe(l.locale);
    expect(isPlatformApproved('hi-IN')).toBe(false);
    expect(isPlatformApproved('en-in')).toBe(true);
  });
});

describe('locale tags', () => {
  it('normalises case and separators, and refuses anything outside the stored subset', () => {
    expect(normalizeLocale('EN-in')).toBe('en-IN');
    expect(normalizeLocale('en_IN')).toBe('en-IN');
    expect(normalizeLocale('sat-olck-in')).toBe('sat-Olck-IN');
    expect(normalizeLocale('hi')).toBe('hi');
    for (const bad of ['', 'english', 'en-INDIA', 'e', 'en-IN-x-private', '<script>', 'en-1N']) {
      expect(normalizeLocale(bad), bad).toBeNull();
    }
  });
});

describe('Accept-Language negotiation', () => {
  it('orders by q-value and keeps header order for ties', () => {
    expect(parseAcceptLanguage('hi-IN;q=0.8, en-IN, ta;q=0.8, *;q=0.1').map((a) => a.tag)).toEqual([
      'en-IN',
      'hi-IN',
      'ta',
    ]);
    expect(parseAcceptLanguage('1x-yy, ;q=, en;q=0, toolongtag')).toEqual([]);
    // An over-long tag degrades to its language.
    expect(parseAcceptLanguage('hi-IN-x-private-a')).toEqual([{ tag: 'hi', q: 1 }]);
  });

  it('picks only from what is offered and falls back to the default', () => {
    expect(negotiateLocale({ offered: ['en-IN'], acceptLanguage: 'hi-IN,hi;q=0.9' })).toBe('en-IN');
    expect(
      negotiateLocale({ offered: ['en-IN', 'hi-IN'], acceptLanguage: 'hi;q=0.9,en;q=0.5' }),
    ).toBe('hi-IN');
    expect(
      negotiateLocale({ offered: ['en-IN', 'hi-IN'], requested: 'en', acceptLanguage: 'hi' }),
    ).toBe('en-IN');
    // An explicit choice that is not offered is ignored, never honoured.
    expect(negotiateLocale({ offered: ['en-IN'], requested: 'ta-IN' })).toBe('en-IN');
    expect(negotiateLocale({ offered: [] })).toBe('en-IN');
  });
});

describe('message catalogues', () => {
  const en = {
    nav: { home: 'Home', greeting: 'Hello, {name}' },
    items_one: '{count} item',
    items_other: '{count} items',
  };

  it('translates, interpolates and pluralises', () => {
    const t = createTranslator('en-IN', en);
    expect(t('nav.home')).toBe('Home');
    expect(t('nav.greeting', { name: 'Synthetic' })).toBe('Hello, Synthetic');
    expect(t.plural('items', 1)).toBe('1 item');
    expect(t.plural('items', 3)).toBe('3 items');
  });

  it('throws on a missing key or a missing value (the build-time test catches both first)', () => {
    const t = createTranslator('en-IN', en);
    expect(() => t('nav.nope')).toThrow(MissingMessageError);
    expect(() => t('nav.greeting')).toThrow(MissingValueError);
  });

  it('a translation falls back to English for a key it lacks', () => {
    const t = createTranslator('xx-IN', { nav: { home: 'TEST-HOME' } }, en);
    expect(t('nav.home')).toBe('TEST-HOME');
    expect(t('nav.greeting', { name: 'A' })).toBe('Hello, A');
  });

  it('reports missing, stale, empty and placeholder-mismatched keys', () => {
    const diff = compareCatalogues(en, {
      nav: { home: '', greeting: 'TEST {who}' },
      items_one: 'TEST {count}',
      stale: 'x',
    });
    expect(diff).toEqual({
      missing: ['items_other'],
      extra: ['stale'],
      placeholderMismatch: ['nav.greeting'],
      empty: ['nav.home'],
    });
    expect(isCompleteTranslation(diff)).toBe(false);
    expect(isCompleteTranslation(compareCatalogues(en, en))).toBe(true);
    expect(() => flattenMessages({ 'a.b': 'x' })).toThrow();
  });
});

describe('notice locale contract (D2)', () => {
  const settings = { defaultLocale: 'en-IN', enabledLocales: ['hi-IN'] };

  it('usable locales drop languages the platform has not approved, even if a row says enabled', () => {
    expect(usableTenantLocales(settings)).toEqual(['en-IN']);
  });

  it('a notice version may only be written in a usable locale', () => {
    expect(assertNoticeLocale('en-in', settings)).toBe('en-IN');
    const code = (locale: string) => {
      try {
        assertNoticeLocale(locale, settings);
        return null;
      } catch (e) {
        return (e as NoticeLocaleError).code;
      }
    };
    expect(code('hi-IN')).toBe('language_not_available');
    expect(code('not a tag')).toBe('invalid_locale');
    // Only en-IN is approved in Phase 1, so any other tag is refused as not available before the
    // enabled check applies.
    expect(code('en-GB')).toBe('language_not_available');
  });

  it('a Data Principal sees a published, usable locale, or nothing', () => {
    expect(
      noticeLocalesForDataPrincipal(settings, ['en-IN', 'hi-IN'], { acceptLanguage: 'hi' }),
    ).toBe('en-IN');
    expect(noticeLocalesForDataPrincipal(settings, ['hi-IN'])).toBeNull();
  });
});
