import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SUSPENSION_LABELS, TEMPLATES, suspensionTemplateKey } from '../src/templates.js';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/src/app');

/** The URL path of every page.tsx under apps/web/src/app (route groups are not part of the URL). */
function servedPaths(dir = appDir, prefix = ''): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) {
      const segment = /^\(.*\)$/.test(name) ? '' : `/${name}`;
      return servedPaths(file, prefix + segment);
    }
    return name === 'page.tsx' ? [prefix === '' ? '/' : prefix] : [];
  });
}

describe('notification links', () => {
  it('every template links to a page apps/web serves', () => {
    const served = new Set(servedPaths());
    expect(served.has('/workspace')).toBe(true);
    const keys = [
      ...Object.keys(TEMPLATES),
      ...Object.keys(SUSPENSION_LABELS).map((c) =>
        suspensionTemplateKey(c as keyof typeof SUSPENSION_LABELS),
      ),
    ];
    for (const key of keys) {
      const template = (TEMPLATES as Record<string, { path: string }>)[key];
      expect(template, key).toBeDefined();
      expect(served.has(template!.path), `${key} -> ${template!.path}`).toBe(true);
    }
  });
});
