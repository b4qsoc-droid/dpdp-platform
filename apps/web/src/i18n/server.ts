import 'server-only';
import { negotiateLocale } from '@dpdp/i18n';
import { cookies, headers } from 'next/headers';
import { cache } from 'react';
import { LOCALE_COOKIE, SOURCE_LOCALE, UI_LOCALES, messagesFor, webTranslator } from './config';

/** The request's UI locale: an offered cookie choice, else Accept-Language, else English. */
export const getLocale = cache(async (): Promise<string> => {
  const [jar, head] = await Promise.all([cookies(), headers()]);
  return negotiateLocale({
    offered: UI_LOCALES,
    requested: jar.get(LOCALE_COOKIE)?.value,
    acceptLanguage: head.get('accept-language'),
    fallback: SOURCE_LOCALE,
  });
});

/** The translator for Server Components (one per request). */
export const getT = cache(async () => {
  const locale = await getLocale();
  return webTranslator(locale, messagesFor(locale));
});
