/**
 * The web UI's message catalogues (M35). English (en-IN) is the source: every key exists there, and a
 * test fails when a key used in the code is missing from it or a translation drifts from it.
 *
 * A UI locale is offered only when the platform has APPROVED the language (@dpdp/i18n) AND a catalogue
 * for it ships here. Phase 1: English only.
 */
import {
  DEFAULT_LOCALE,
  approvedPlatformLocales,
  createTranslator,
  type Messages,
  type MessageValues,
  type Translator,
} from '@dpdp/i18n';
import type { ReactNode } from 'react';
import en from '../../messages/en.json';
import { renderRich, type RichTags } from './rich';

export const SOURCE_LOCALE = DEFAULT_LOCALE;

export const CATALOGUES: Readonly<Record<string, Messages>> = { [SOURCE_LOCALE]: en };

/** Locales the UI can be shown in. */
export const UI_LOCALES: readonly string[] = approvedPlatformLocales().filter(
  (l) => CATALOGUES[l] !== undefined,
);

/** An explicit choice (set by a future language switcher); only an offered locale is honoured. */
export const LOCALE_COOKIE = 'dpdp_locale';

export const messagesFor = (locale: string): Messages => CATALOGUES[locale] ?? en;

export interface WebTranslator extends Translator {
  /** A message with `<tag>…</tag>` markers rendered through React. */
  rich(key: string, tags: RichTags, values?: MessageValues): ReactNode;
  /** `plural` with `<tag>…</tag>` markers. */
  richPlural(key: string, count: number, tags: RichTags, values?: MessageValues): ReactNode;
}

export function webTranslator(locale: string, messages: Messages): WebTranslator {
  const t = createTranslator(locale, messages) as WebTranslator;
  t.rich = (key, tags, values) => renderRich(t(key, values), tags);
  t.richPlural = (key, count, tags, values) => renderRich(t.plural(key, count, values), tags);
  return t;
}
