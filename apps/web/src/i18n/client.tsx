'use client';

import type { Messages } from '@dpdp/i18n';
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { webTranslator, type WebTranslator } from './config';

const I18nContext = createContext<WebTranslator | null>(null);

/** Supplies the request's locale and catalogue to Client Components (set once, in the root layout). */
export function I18nProvider({
  locale,
  messages,
  children,
}: {
  locale: string;
  messages: Messages;
  children: ReactNode;
}) {
  const t = useMemo(() => webTranslator(locale, messages), [locale, messages]);
  return <I18nContext.Provider value={t}>{children}</I18nContext.Provider>;
}

/** The translator for Client Components. */
export function useT(): WebTranslator {
  const t = useContext(I18nContext);
  if (!t) throw new Error('useT() needs <I18nProvider> above it');
  return t;
}
