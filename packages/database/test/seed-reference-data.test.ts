/**
 * The placeholder seed (plans + draft agreements) is idempotent, writes no entitlements and no
 * legal text, and runs with the dpdp_platform role only.
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, inject } from 'vitest';
import {
  PLACEHOLDER_AGREEMENTS,
  PLACEHOLDER_NOTICE,
  seedReferenceData,
} from '../scripts/seed-reference-data.js';
import { getClient } from '../src/internal.js';
import { createOwnerClient, type OwnerClient } from '../test-support/index.js';

let owner: OwnerClient;

beforeAll(() => {
  owner = createOwnerClient(inject('dbUrls').owner);
});

afterAll(async () => {
  await owner.$disconnect();
});

describe('seedReferenceData', () => {
  it('creates the placeholder plans and agreements, then changes nothing on a re-run', async () => {
    const platform = getClient('platform');
    expect(await seedReferenceData(platform)).toEqual({ plansCreated: 3, agreementsCreated: 3 });
    expect(await seedReferenceData(platform)).toEqual({ plansCreated: 0, agreementsCreated: 0 });

    const plans = await owner.plan.findMany({
      where: { code: { in: ['TRIAL', 'STARTER', 'PROFESSIONAL'] } },
      include: { entitlements: true },
      orderBy: { code: 'asc' },
    });
    expect(plans.map((p) => p.code)).toEqual(['PROFESSIONAL', 'STARTER', 'TRIAL']);
    const trial = plans.find((p) => p.code === 'TRIAL')!;
    expect(trial).toMatchObject({ isTrial: true, trialDays: 14, isActive: true });
    for (const p of plans.filter((x) => x.code !== 'TRIAL')) {
      expect(p).toMatchObject({ isTrial: false, trialDays: null });
    }
    // Entitlements are the product owner's decision: none are invented.
    for (const p of plans) {
      expect(p.entitlements).toEqual([]);
      expect(p.description).toContain('PLACEHOLDER');
    }
  });

  it('does not overwrite a plan the product owner has already edited', async () => {
    await owner.plan.update({
      where: { code: 'STARTER' },
      data: { name: 'Edited by product owner' },
    });
    await seedReferenceData(getClient('platform'));
    expect((await owner.plan.findUniqueOrThrow({ where: { code: 'STARTER' } })).name).toBe(
      'Edited by product owner',
    );
  });

  it('seeds v0.1 of the three agreements with placeholder text only, unapproved', async () => {
    const docs = await owner.agreementDocument.findMany({ where: { version: 'v0.1' } });
    expect(docs.map((d) => d.type).sort()).toEqual([
      'DATA_PROCESSING_AGREEMENT',
      'PLATFORM_PRIVACY_NOTICE',
      'TERMS_OF_SERVICE',
    ]);
    for (const doc of docs) {
      const source = PLACEHOLDER_AGREEMENTS.find((a) => a.type === doc.type)!;
      expect(source.body.startsWith(PLACEHOLDER_NOTICE)).toBe(true);
      expect(PLACEHOLDER_NOTICE).toBe('DRAFT - pending legal approval');
      expect(doc.body).toBe(source.body);
      expect(doc.body).toContain('DRAFT - pending legal approval');
      expect(doc.contentHash).toBe(createHash('sha256').update(source.body, 'utf8').digest('hex'));
      expect(doc.title).toContain('DRAFT');
      expect(doc.approvedById).toBeNull();
      expect(doc.objectKey).toBeNull();
    }
  });

  it('the stored body is immutable, and a body whose hash does not match is refused', async () => {
    const doc = await owner.agreementDocument.findFirstOrThrow({ where: { version: 'v0.1' } });
    // The immutability trigger blocks any UPDATE, so neither the text nor the hash can change.
    await expect(
      owner.agreementDocument.update({ where: { id: doc.id }, data: { body: 'tampered' } }),
    ).rejects.toThrow(/immutable/);
    await expect(owner.agreementDocument.delete({ where: { id: doc.id } })).rejects.toThrow(
      /immutable/,
    );

    const base = {
      type: 'ACCEPTABLE_USE_POLICY' as const,
      title: 'AUP (test)',
      effectiveAt: new Date(),
    };
    // Hash does not match the body: the CHECK refuses it.
    await expect(
      owner.agreementDocument.create({
        data: { ...base, version: 'bad-hash', body: 'some text', contentHash: 'a'.repeat(64) },
      }),
    ).rejects.toThrow(/ck_agreement_body_hash/);
    // Matching hash is accepted, and a NULL body (object-stored text) needs no hash match.
    const body = 'synthetic body ✓';
    await owner.agreementDocument.create({
      data: {
        ...base,
        version: 'good-hash',
        body,
        contentHash: createHash('sha256').update(body, 'utf8').digest('hex'),
      },
    });
    await owner.agreementDocument.create({
      data: { ...base, version: 'no-body', contentHash: 'b'.repeat(64) },
    });
  });
});
