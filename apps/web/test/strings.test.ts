import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { flattenMessages } from '@dpdp/i18n';
import { describe, expect, it } from 'vitest';
import en from '../messages/en.json';

/** The public privacy centre's text lives in the catalogue under `portal.*` (M35). */
const portal = Object.fromEntries(
  Object.entries(flattenMessages(en)).filter(([key]) => key.startsWith('portal.')),
);

describe('portal strings', () => {
  it('has only non-empty messages', () => {
    expect(Object.keys(portal).length).toBeGreaterThan(80);
    for (const [name, text] of Object.entries(portal))
      expect(text.trim().length, name).toBeGreaterThan(0);
  });

  it('holds no markup (the pages render these as text)', () => {
    for (const [name, text] of Object.entries(portal)) expect(text, name).not.toMatch(/[<>]/);
  });

  it('names every request and grievance status and type the API can return', () => {
    for (const s of [
      'RECEIVED',
      'IDENTITY_PENDING',
      'VERIFIED',
      'ASSIGNED',
      'IN_PROGRESS',
      'ACTION_APPROVED',
      'REFUSED',
      'RESPONDED',
      'CLOSED',
      'RESOLVED',
      'ESCALATED',
    ])
      expect(portal[`portal.me.statuses.${s}`], s).toBeTruthy();
    for (const t of ['ACCESS', 'CORRECTION', 'COMPLETION', 'UPDATING', 'ERASURE', 'NOMINATION'])
      expect(portal[`portal.me.requestTypes.${t}`], t).toBeTruthy();
    for (const c of ['NOTICE', 'CONSENT', 'RIGHTS_REQUEST', 'DATA_ACCURACY', 'SECURITY', 'OTHER'])
      expect(portal[`portal.me.grievanceCategories.${c}`], c).toBeTruthy();
    for (const d of ['GRANTED', 'DECLINED', 'WITHDRAWN'])
      expect(portal[`portal.me.consentDecision.${d}`], d).toBeTruthy();
  });
});

describe('no raw HTML injection anywhere in the web app', () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name);
      return statSync(full).isDirectory() ? walk(full) : [full];
    });

  it('never uses dangerouslySetInnerHTML or innerHTML in src/', () => {
    const files = walk(path.resolve(import.meta.dirname, '../src')).filter((f) =>
      /\.tsx?$/.test(f),
    );
    expect(files.length).toBeGreaterThan(20);
    for (const file of files) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(
        /dangerouslySetInnerHTML|\.innerHTML\s*=/,
      );
    }
  });
});
