/**
 * Message catalogues: nested JSON objects of strings (English is the source, `en.json`). A message may
 * contain `{name}` placeholders, filled from the values passed in; nothing in a value is interpreted
 * (no HTML, no nested messages), and React escapes it when rendering. Plurals use two keys,
 * `<key>_one` and `<key>_other`, chosen with Intl.PluralRules for the active locale.
 *
 * A key that the English catalogue lacks is a programming error and throws (`MissingMessageError`): the
 * catalogue test finds every key used in the code and fails the build first. A key that only a
 * translation lacks falls back to English, so a partial translation can never blank out a screen (but a
 * language with a partial catalogue is not approved; see languages.ts).
 */

export interface Messages {
  [key: string]: string | Messages;
}

export type MessageValues = Readonly<Record<string, string | number>>;

export class MissingMessageError extends Error {
  constructor(readonly key: string) {
    super(`Missing message: ${key}`);
    this.name = 'MissingMessageError';
  }
}

export class MissingValueError extends Error {
  constructor(
    readonly key: string,
    readonly placeholder: string,
  ) {
    super(`Message ${key} needs a value for {${placeholder}}`);
    this.name = 'MissingValueError';
  }
}

/** `{ a: { b: 'x' } }` -> `{ 'a.b': 'x' }`. Keys may not contain dots themselves. */
export function flattenMessages(messages: Messages, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(messages)) {
    if (k.includes('.'))
      throw new Error(`Message key segments may not contain a dot: ${prefix}${k}`);
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') out[key] = v;
    else Object.assign(out, flattenMessages(v, key));
  }
  return out;
}

const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** The placeholder names of one message, sorted and unique. */
export function placeholdersOf(message: string): string[] {
  return [...new Set([...message.matchAll(PLACEHOLDER)].map((m) => m[1]!))].sort();
}

export function formatMessage(key: string, message: string, values: MessageValues = {}): string {
  return message.replace(PLACEHOLDER, (_all, name: string) => {
    const v = values[name];
    if (v === undefined) throw new MissingValueError(key, name);
    return String(v);
  });
}

export interface Translator {
  readonly locale: string;
  (key: string, values?: MessageValues): string;
  /** `<key>_one` / `<key>_other` by Intl.PluralRules; `{count}` is filled with the number. */
  plural(key: string, count: number, values?: MessageValues): string;
  has(key: string): boolean;
}

export function createTranslator(
  locale: string,
  messages: Messages | Record<string, string>,
  fallback?: Messages | Record<string, string>,
): Translator {
  const own = flattenMessages(messages as Messages);
  const base = fallback ? flattenMessages(fallback as Messages) : {};
  const lookup = (key: string): string => {
    const m = own[key] ?? base[key];
    if (m === undefined) throw new MissingMessageError(key);
    return m;
  };
  const rules = new Intl.PluralRules(locale);
  const t = ((key: string, values?: MessageValues) =>
    formatMessage(key, lookup(key), values)) as Translator;
  Object.defineProperty(t, 'locale', { value: locale });
  t.plural = (key, count, values = {}) => {
    const form = rules.select(count) === 'one' ? 'one' : 'other';
    const full = `${key}_${form}`;
    return formatMessage(full, lookup(full), { ...values, count });
  };
  t.has = (key) => own[key] !== undefined || base[key] !== undefined;
  return t;
}

export interface CatalogueDiff {
  /** Keys in the source that the translation lacks. */
  missing: string[];
  /** Keys in the translation that the source does not have (stale). */
  extra: string[];
  /** Keys whose placeholders differ (a translation must use exactly the source's placeholders). */
  placeholderMismatch: string[];
  /** Keys whose translation is empty. */
  empty: string[];
}

/** Compares a translation with the source catalogue, key by key. */
export function compareCatalogues(source: Messages, translation: Messages): CatalogueDiff {
  const s = flattenMessages(source);
  const t = flattenMessages(translation);
  const diff: CatalogueDiff = { missing: [], extra: [], placeholderMismatch: [], empty: [] };
  for (const [key, message] of Object.entries(s)) {
    const other = t[key];
    if (other === undefined) diff.missing.push(key);
    else if (other.trim() === '') diff.empty.push(key);
    else if (placeholdersOf(other).join(',') !== placeholdersOf(message).join(','))
      diff.placeholderMismatch.push(key);
  }
  for (const key of Object.keys(t)) if (s[key] === undefined) diff.extra.push(key);
  return diff;
}

/** True when a translation is complete enough to be approved: nothing missing, stale, empty or mismatched. */
export function isCompleteTranslation(diff: CatalogueDiff): boolean {
  return (
    diff.missing.length === 0 &&
    diff.extra.length === 0 &&
    diff.placeholderMismatch.length === 0 &&
    diff.empty.length === 0
  );
}
