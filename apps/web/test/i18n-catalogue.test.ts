/**
 * M35: the message catalogue is complete for the code that uses it.
 *
 * - Every key the web code passes to t(), t.plural(), t.rich() or t.richPlural(), and every key in the
 *   label tables (*_KEY), exists in messages/en.json; plural keys have both `_one` and `_other`.
 * - A key built from a template (`labels.role.${role}`) has at least one message under its prefix.
 * - The translator refuses an unknown key instead of showing it.
 * - Any other shipped catalogue has exactly the English keys and placeholders.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MissingMessageError,
  compareCatalogues,
  flattenMessages,
  isCompleteTranslation,
  placeholdersOf,
} from '@dpdp/i18n';
import { describe, expect, it } from 'vitest';
import en from '../messages/en.json';
import { CATALOGUES, SOURCE_LOCALE, UI_LOCALES, webTranslator } from '../src/i18n/config';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const flat = flattenMessages(en);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sources(full);
    return /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

const files = sources(root).map((f) => ({
  file: path.relative(root, f),
  text: readFileSync(f, 'utf8'),
}));

const KEY = String.raw`[a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9_]+)+`;
const CALL = new RegExp(String.raw`\bt(\.(?:plural|rich|richPlural))?\(\s*'(${KEY})'`, 'g');
const TEMPLATE_CALL = /\bt(?:\.\w+)?\(\s*`([a-z][\w.]*)\.\$\{/g;
/** Values of the label-key tables, e.g. CLIENT_ADMIN: 'labels.role.CLIENT_ADMIN'. */
const TABLE_VALUE = new RegExp(String.raw`^\s+\w+: '(${KEY})',$`, 'gm');
const KEY_CONST = new RegExp(String.raw`_KEY = '(${KEY})'`, 'g');
/** Navigation and tab tables: { href: '/documents', key: 'nav.documents' }. */
const KEY_PROP = new RegExp(String.raw`\bkey: '(${KEY})'`, 'g');

describe('message catalogue', () => {
  it('has every key the code uses', () => {
    const missing: string[] = [];
    for (const { file, text } of files) {
      for (const m of text.matchAll(CALL)) {
        const [, kind, key] = m as unknown as [string, string | undefined, string];
        const plural = kind === '.plural' || kind === '.richPlural';
        const needed = plural ? [`${key}_one`, `${key}_other`] : [key];
        for (const k of needed) if (flat[k] === undefined) missing.push(`${file}: ${k}`);
      }
      for (const m of text.matchAll(TEMPLATE_CALL)) {
        const prefix = `${m[1]}.`;
        if (!Object.keys(flat).some((k) => k.startsWith(prefix)))
          missing.push(`${file}: ${prefix}*`);
      }
      for (const m of text.matchAll(KEY_PROP)) {
        if (flat[m[1]!] === undefined) missing.push(`${file}: ${m[1]}`);
      }
      if (/_KEY\b/.test(text)) {
        for (const m of [...text.matchAll(TABLE_VALUE), ...text.matchAll(KEY_CONST)]) {
          if (flat[m[1]!] === undefined) missing.push(`${file}: ${m[1]}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('finds the keys it checks (the scan itself works)', () => {
    const used = files.flatMap(({ text }) => [...text.matchAll(CALL)].map((m) => m[2]));
    expect(used.length).toBeGreaterThan(300);
    expect(used).toContain('signIn.title');
    const tableKeys = files.flatMap(({ text }) => [...text.matchAll(KEY_PROP)].map((m) => m[1]));
    expect(tableKeys).toContain('nav.documents');
  });

  it('has no empty message and only {name} placeholders', () => {
    for (const [key, message] of Object.entries(flat)) {
      expect(message.trim(), key).not.toBe('');
      for (const name of placeholdersOf(message)) expect(name, key).toMatch(/^[a-zA-Z]\w*$/);
    }
  });

  it('has no mis-encoded characters (UTF-8 read as Latin-1, e.g. "Â·" for "·")', () => {
    const garbled = Object.entries(flat).filter(([, message]) => /Â|â€|Ã/.test(message));
    expect(garbled).toEqual([]);
  });

  it('refuses an unknown key instead of rendering it', () => {
    const t = webTranslator(SOURCE_LOCALE, en);
    expect(() => t('no.such.key')).toThrow(MissingMessageError);
    expect(() => t.plural('no.such.plural', 2)).toThrow(MissingMessageError);
    expect(t.plural('controls.count', 1)).toBe('1 control');
    expect(t.plural('controls.count', 3)).toBe('3 controls');
  });

  it('offers only English in the UI, and any other catalogue matches English key for key', () => {
    expect(UI_LOCALES).toEqual(['en-IN']);
    for (const [locale, messages] of Object.entries(CATALOGUES)) {
      if (locale === SOURCE_LOCALE) continue;
      const diff = compareCatalogues(en, messages);
      expect(isCompleteTranslation(diff), `${locale}: ${JSON.stringify(diff)}`).toBe(true);
    }
  });
});
