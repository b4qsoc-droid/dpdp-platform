import type { WebTranslator } from '@/i18n/config';

/**
 * The catalogue's label for a status, type or category the API returned (`group` is the catalogue
 * path, e.g. 'portal.me.statuses'). A value this build has no label for is shown as it came, so a
 * newer API value never blanks a screen.
 */
export function portalLabel(t: WebTranslator, group: string, value: string): string {
  const key = `${group}.${value}`;
  return t.has(key) ? t(key) : value;
}
