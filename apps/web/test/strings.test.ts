import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { S } from '../src/lib/portal-strings';

function leaves(value: unknown, trail: string, out: [string, unknown][]) {
  if (typeof value === 'object' && value !== null) {
    for (const [k, v] of Object.entries(value)) leaves(v, `${trail}.${k}`, out);
  } else out.push([trail, value]);
}

describe('portal strings', () => {
  const all: [string, unknown][] = [];
  leaves(S, 'S', all);

  it('has only non-empty strings and functions that return non-empty strings', () => {
    expect(all.length).toBeGreaterThan(80);
    for (const [name, value] of all) {
      const text =
        typeof value === 'function' ? (value as (...a: unknown[]) => unknown)('x', 1, 'y') : value;
      expect(typeof text, name).toBe('string');
      expect((text as string).trim().length, name).toBeGreaterThan(0);
    }
  });

  it('holds no markup (the pages render strings as text)', () => {
    for (const [name, value] of all) {
      if (typeof value === 'string') expect(value, name).not.toMatch(/[<>]/);
    }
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
    ]) {
      expect(S.me.statuses[s], s).toBeTruthy();
    }
    for (const t of ['ACCESS', 'CORRECTION', 'COMPLETION', 'UPDATING', 'ERASURE', 'NOMINATION']) {
      expect(S.me.requestTypes[t], t).toBeTruthy();
    }
    for (const c of ['NOTICE', 'CONSENT', 'RIGHTS_REQUEST', 'DATA_ACCURACY', 'SECURITY', 'OTHER']) {
      expect(S.me.grievanceCategories[c], c).toBeTruthy();
    }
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
