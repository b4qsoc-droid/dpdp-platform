/**
 * pnpm db:seed-reference: loads plans and agreement versions from files, idempotently, in one
 * transaction, never inventing text, never touching users or tenants. Runs against its own fresh
 * database so the placeholder seed's rows in the shared test database do not interfere.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ReferenceDataError,
  applyReferenceSet,
  loadReferenceSet,
  referenceSetDir,
} from '../scripts/seed-reference.js';
import { createOwnerClient, prepareTestDatabase, type OwnerClient } from '../test-support/index.js';

const STAGING = referenceSetDir('staging');
let db: OwnerClient;
const scratch: string[] = [];

/** A copy of the staging set that a test may edit. */
function copyOfStaging(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'refset-'));
  cpSync(STAGING, dir, { recursive: true });
  scratch.push(dir);
  return dir;
}
const editJson = (dir: string, file: string, edit: (v: Record<string, unknown>) => void) => {
  const value = JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as Record<string, unknown>;
  edit(value);
  writeFileSync(path.join(dir, file), JSON.stringify(value));
};

beforeAll(async () => {
  const urls = await prepareTestDatabase('dpdp_test_reference');
  db = createOwnerClient(urls.owner);
});
afterAll(async () => {
  await db.$disconnect();
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

describe('the staging reference set', () => {
  it('is valid, marks every agreement text as not legal text, and has one active trial plan', () => {
    const set = loadReferenceSet(STAGING);
    expect(set.plans.filter((p) => p.isTrial && p.isActive)).toHaveLength(1);
    expect(set.agreements.map((a) => a.type).sort()).toEqual([
      'DATA_PROCESSING_AGREEMENT',
      'PLATFORM_PRIVACY_NOTICE',
      'TERMS_OF_SERVICE',
    ]);
    for (const a of set.agreements) {
      expect(a.body.startsWith('STAGING ONLY – NOT LEGAL TEXT')).toBe(true);
      expect(a.title).toContain('STAGING ONLY');
    }
  });
});

describe('applyReferenceSet', () => {
  it('loads the set into an empty database, then changes nothing on a re-run', async () => {
    const set = loadReferenceSet(STAGING);
    const entitlementCount = set.plans.reduce((n, p) => n + p.entitlements.length, 0);
    const first = await applyReferenceSet(db, set);
    expect(first).toEqual({
      plans: { created: set.plans.length, updated: 0, unchanged: 0 },
      entitlements: { created: entitlementCount, updated: 0, unchanged: 0 },
      agreements: { created: set.agreements.length, unchanged: 0 },
    });
    const again = await applyReferenceSet(db, set);
    expect(again).toEqual({
      plans: { created: 0, updated: 0, unchanged: set.plans.length },
      entitlements: { created: 0, updated: 0, unchanged: entitlementCount },
      agreements: { created: 0, unchanged: set.agreements.length },
    });
    const stored = await db.agreementDocument.findMany({ where: { version: 'staging-1' } });
    expect(stored).toHaveLength(3);
    for (const doc of stored) {
      expect(doc.body).toMatch(/^STAGING ONLY – NOT LEGAL TEXT/);
      expect(doc.approvedById).toBeNull();
    }
  });

  it('creates no users, tenants, memberships or subscriptions', async () => {
    expect(await db.user.count()).toBe(0);
    expect(await db.tenant.count()).toBe(0);
    expect(await db.membership.count()).toBe(0);
    expect(await db.subscription.count()).toBe(0);
  });

  it('upserts: a changed plan or limit in the file is applied; unlisted rows are left alone', async () => {
    const trial = await db.plan.findUniqueOrThrow({ where: { code: 'TRIAL' } });
    const extra = await db.planEntitlement.create({
      data: { planId: trial.id, featureKey: 'limit.unlisted_test', enabled: true, limitValue: 7 },
    });
    const dir = copyOfStaging();
    editJson(dir, 'plans.json', (v) => {
      const plans = v.plans as {
        code: string;
        name: string;
        entitlements: { feature_key: string; limit_value: number | null }[];
      }[];
      const t = plans.find((p) => p.code === 'TRIAL')!;
      t.name = 'Trial (renamed in file)';
      t.entitlements.find((e) => e.feature_key === 'limit.users')!.limit_value = 6;
    });
    const s = await applyReferenceSet(db, loadReferenceSet(dir));
    expect(s.plans.updated).toBe(1);
    expect(s.entitlements.updated).toBe(1);
    expect((await db.plan.findUniqueOrThrow({ where: { code: 'TRIAL' } })).name).toBe(
      'Trial (renamed in file)',
    );
    expect(
      (await db.planEntitlement.findUniqueOrThrow({ where: { id: extra.id } })).limitValue,
    ).toBe(7);
    // Back to the committed values.
    await applyReferenceSet(db, loadReferenceSet(STAGING));
  });

  it('refuses to change a published agreement version, and leaves the database unchanged', async () => {
    const dir = copyOfStaging();
    writeFileSync(
      path.join(dir, 'agreements/terms-of-service.txt'),
      'STAGING ONLY – NOT LEGAL TEXT\n\nEdited.\n',
    );
    editJson(dir, 'plans.json', (v) => {
      (v.plans as { code: string; name: string }[])[0]!.name = 'Must be rolled back';
    });
    await expect(applyReferenceSet(db, loadReferenceSet(dir))).rejects.toThrow(
      /TERMS_OF_SERVICE version staging-1 already exists with different content/,
    );
    // One transaction: the plan change before the failure was rolled back.
    expect((await db.plan.findUniqueOrThrow({ where: { code: 'TRIAL' } })).name).toBe('Trial');
  });

  it('a new agreement version is added next to the old one', async () => {
    const dir = copyOfStaging();
    editJson(dir, 'agreements.json', (v) => {
      const list = v.agreements as Record<string, string>[];
      list.push({ ...list[0]!, version: 'staging-2', effective_at: '2026-12-19T00:00:00.000Z' });
    });
    const s = await applyReferenceSet(db, loadReferenceSet(dir));
    expect(s.agreements).toEqual({ created: 1, unchanged: 3 });
    expect(await db.agreementDocument.count({ where: { type: 'TERMS_OF_SERVICE' } })).toBe(2);
  });
});

describe('loadReferenceSet refuses incomplete or invented content', () => {
  const broken = (mutate: (dir: string) => void) => {
    const dir = copyOfStaging();
    mutate(dir);
    return () => loadReferenceSet(dir);
  };

  it.each([
    [
      'a missing agreement text file',
      (d: string) => rmSync(path.join(d, 'agreements/terms-of-service.txt')),
      /terms-of-service.txt is missing/,
    ],
    [
      'an empty agreement text file',
      (d: string) => writeFileSync(path.join(d, 'agreements/platform-privacy-notice.txt'), '  \n'),
      /platform-privacy-notice.txt is empty/,
    ],
    [
      'a missing plans.json',
      (d: string) => rmSync(path.join(d, 'plans.json')),
      /plans.json is missing/,
    ],
    [
      'malformed JSON',
      (d: string) => writeFileSync(path.join(d, 'agreements.json'), '{ nope'),
      /not valid JSON/,
    ],
    [
      'no active trial plan',
      (d: string) =>
        editJson(d, 'plans.json', (v) => {
          for (const p of v.plans as { is_trial: boolean; trial_days: number | null }[]) {
            p.is_trial = false;
            p.trial_days = null;
          }
        }),
      /exactly one active trial plan/,
    ],
    [
      'a file outside the set',
      (d: string) =>
        editJson(d, 'agreements.json', (v) => {
          (v.agreements as { file: string }[])[0]!.file = '../../outside.txt';
        }),
      /must be a path inside the set/,
    ],
    [
      'an unknown agreement type',
      (d: string) =>
        editJson(d, 'agreements.json', (v) => {
          (v.agreements as { type: string }[])[0]!.type = 'COOKIE_POLICY';
        }),
      /type must be one of/,
    ],
    [
      'a limit without a number',
      (d: string) =>
        editJson(d, 'plans.json', (v) => {
          const e = (
            v.plans as { entitlements: { feature_key: string; limit_value: unknown }[] }[]
          )[0]!.entitlements.find((x) => x.feature_key === 'limit.users')!;
          e.limit_value = null;
        }),
      /limit_value must be a whole number/,
    ],
  ])('%s', (_name, mutate, message) => {
    const load = broken(mutate);
    expect(load).toThrow(ReferenceDataError);
    expect(load).toThrow(message);
  });

  // Plan codes and agreement versions are written to audit metadata on sign-up; one the audit guard
  // refuses would make every POST /api/v1/tenants fail with a 500, so the loader refuses it first.
  it.each([
    ['plans.json', 'plans', 'code', 'PLAN1234567', /plans\.json plans\[0\]\.code fails the audit/],
    [
      'agreements.json',
      'agreements',
      'version',
      '20261222',
      /agreements\.json agreements\[0\]\.version fails the audit/,
    ],
  ])(
    'a %s value with 7 or more consecutive digits (it would be refused by the audit log)',
    (file, list, field, value, message) => {
      const dir = copyOfStaging();
      editJson(dir, file, (v) => {
        (v[list] as Record<string, unknown>[])[0]![field] = value;
      });
      let error: unknown;
      try {
        loadReferenceSet(dir);
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(ReferenceDataError);
      const text = (error as Error).message;
      expect(text).toMatch(message);
      expect(text).toMatch(/long digit sequences are not allowed/);
      // The field is named; the value itself is not repeated in the error (it could be an ID number).
      expect(text).not.toContain(value);
    },
  );

  it('a set that does not exist', () => {
    expect(() => loadReferenceSet(referenceSetDir('no-such-set'))).toThrow(/not found/);
    expect(() => referenceSetDir('../etc')).toThrow(ReferenceDataError);
  });
});
