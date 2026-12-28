/**
 * Plan page (U10): every module a plan can grant has a plain name, and a module without screens is
 * shown as "Not available yet", never as included.
 */
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODULES } from '@dpdp/auth';
import { flattenMessages } from '@dpdp/i18n';
import { describe, expect, it } from 'vitest';
import en from '../messages/en.json';
import {
  ENTITLEMENT_SOURCE_LABEL_KEY,
  MODULES_WITHOUT_SCREENS,
  PLAN_MODULE_LABEL_KEY,
  moduleOf,
} from '../src/lib/plan-labels';

const flat = flattenMessages(en);
const appDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'app', '(app)');

function pagePaths(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return pagePaths(full);
    return name === 'page.tsx' ? [path.relative(appDir, full).replaceAll('\\', '/')] : [];
  });
}

describe('plan labels', () => {
  it('names every module in plain words, not its key', () => {
    for (const m of MODULES) {
      const message = flat[PLAN_MODULE_LABEL_KEY[m]];
      expect(message, m).toBeDefined();
      expect(message, m).not.toContain('_');
      expect(message, m).not.toBe(m);
    }
  });

  it('names every entitlement source', () => {
    for (const key of Object.values(ENTITLEMENT_SOURCE_LABEL_KEY))
      expect(flat[key], key).toBeDefined();
    expect(flat['plan.notAvailableYet']).toBe('Not available yet');
  });

  it('marks risk, DPIA and integrations as not available, and they really have no screen', () => {
    expect([...MODULES_WITHOUT_SCREENS].sort()).toEqual(['dpia', 'integrations', 'risk']);
    const pages = pagePaths(appDir);
    expect(pages.length).toBeGreaterThan(30);
    for (const m of MODULES_WITHOUT_SCREENS) {
      expect(
        pages.filter((p) => p.split('/').includes(m)),
        `${m} has a screen now: remove it from MODULES_WITHOUT_SCREENS`,
      ).toEqual([]);
    }
  });

  it('reads the module out of a feature key', () => {
    expect(moduleOf('module.privacy_requests')).toBe('privacy_requests');
    expect(moduleOf('limit.users')).toBeNull();
    expect(moduleOf('module.unknown')).toBeNull();
  });
});
