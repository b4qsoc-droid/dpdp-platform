import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { build } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';
import { VERSION } from '../src/version.js';

const root = resolve(import.meta.dirname, '..');
const sources = readdirSync(join(root, 'src'))
  .filter((f) => f.endsWith('.ts'))
  .map((f) => [f, readFileSync(join(root, 'src', f), 'utf8')] as const);

describe('source rules', () => {
  it('never parses HTML, evaluates code or writes style attributes', () => {
    const banned = [
      /\binnerHTML\b/,
      /\bouterHTML\b/,
      /\binsertAdjacentHTML\b/,
      /\bdocument\.write\b/,
      /\beval\s*\(/,
      /\bnew Function\b/,
      /\bsetTimeout\s*\(\s*['"`]/,
      /\.style\.|\.style\[|setAttribute\(\s*['"]style['"]/,
      /\bDOMParser\b/,
      /\bcreateContextualFragment\b/,
    ];
    for (const [file, text] of sources) {
      const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      for (const re of banned) expect(re.test(code), `${file}: ${re}`).toBe(false);
    }
  });

  it('has zero runtime dependencies and keeps VERSION in step with package.json', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      version: string;
      dependencies?: object;
    };
    expect(pkg.dependencies).toBeUndefined();
    expect(pkg.version).toBe(VERSION);
  });
});

describe('bundle', () => {
  let iife = '';
  let esm = '';
  beforeAll(async () => {
    await build({ root, logLevel: 'silent' });
    await build({ root, logLevel: 'silent', mode: 'esm' });
    iife = readFileSync(join(root, 'dist/sdk.js'), 'utf8');
    esm = readFileSync(join(root, 'dist/index.js'), 'utf8');
  }, 60_000);

  it('is one IIFE file under 25 KB gzip', () => {
    const gz = gzipSync(iife).length;
    console.warn(`dist/sdk.js: ${iife.length} bytes, ${gz} bytes gzip`);
    expect(gz).toBeLessThan(25 * 1024);
    expect(statSync(join(root, 'dist/sdk.js')).isFile()).toBe(true);
    expect(iife.trimStart().startsWith('(function')).toBe(true);
  });

  it('contains no eval, no hard-coded host and no ES2020+ operators', () => {
    for (const code of [iife, esm]) {
      expect(code).not.toMatch(/\beval\s*\(|new Function\b/);
      expect(code).not.toMatch(/https?:\/\/[a-z0-9.-]+\.[a-z]{2,}/i);
      expect(code).not.toMatch(/\w\?\.[\w([]/);
      expect(code).not.toMatch(/\?\?/);
    }
  });
});
