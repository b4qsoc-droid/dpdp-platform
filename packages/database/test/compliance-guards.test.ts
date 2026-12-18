/**
 * Database guarantees behind the compliance engine (M27/M36/M37/M40): a catalogue version can be
 * edited only while DRAFT, assessments can pin only an APPROVED version, generated tasks are unique
 * per control, and the Rule 6 tag is a-g. These hold below the application, even for the owner role,
 * so they are tested with the owner client. All catalogue content is synthetic ("TEST-REQ-1").
 */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  createOwnerClient,
  seedMembership,
  seedTenant,
  seedUser,
  type OwnerClient,
} from '../test-support/index.js';

let owner: OwnerClient;
let userId: string;
let tenantA: string;
let tenantB: string;
const suffix = () => randomBytes(4).toString('hex');

async function draftVersion() {
  const framework = await owner.regulatoryFramework.create({
    data: { code: `TEST-FW-${suffix()}`, name: 'Synthetic framework' },
  });
  return owner.catalogueVersion.create({
    data: {
      frameworkId: framework.id,
      version: '1',
      legalSourceNote: 'Synthetic note.',
      requirements: {
        create: [
          {
            reference: 'TEST-REQ-1',
            title: 'Synthetic requirement',
            summary: 'Synthetic.',
            sourceCitation: 'Synthetic citation',
            conditionKeys: [],
          },
        ],
      },
    },
  });
}

const approve = (id: string) =>
  owner.catalogueVersion.update({
    where: { id },
    data: { status: 'APPROVED', approvedById: userId, approvedAt: new Date() },
  });

beforeAll(async () => {
  owner = createOwnerClient(inject('dbUrls').owner);
  userId = (await seedUser(owner)).id;
  const other = (await seedUser(owner)).id;
  tenantA = (await seedTenant(owner, userId)).id;
  tenantB = (await seedTenant(owner, other)).id;
  await seedMembership(owner, tenantA, userId, 'CLIENT_ADMIN');
  await seedMembership(owner, tenantB, other, 'CLIENT_ADMIN');
});
afterAll(async () => {
  await owner.$disconnect();
});

describe('catalogue version lifecycle (trigger)', () => {
  it('a DRAFT is editable and deletable with its content', async () => {
    const v = await draftVersion();
    await owner.catalogueVersion.update({ where: { id: v.id }, data: { legalSourceNote: 'New.' } });
    await owner.controlDefinition.create({
      data: {
        catalogueVersionId: v.id,
        code: 'TEST-CTL-1',
        title: 'Synthetic control',
        description: 'Synthetic.',
        category: 'TEST',
        evidenceCriteria: [],
        conditionKeys: [],
      },
    });
    await owner.controlDefinition.deleteMany({ where: { catalogueVersionId: v.id } });
    await owner.requirement.deleteMany({ where: { catalogueVersionId: v.id } });
    await owner.catalogueVersion.delete({ where: { id: v.id } });
  });

  it('publishing needs an approver and an approval time', async () => {
    const v = await draftVersion();
    await expect(
      owner.catalogueVersion.update({ where: { id: v.id }, data: { status: 'APPROVED' } }),
    ).rejects.toThrow();
    await expect(
      owner.catalogueVersion.update({ where: { id: v.id }, data: { status: 'RETIRED' } }),
    ).rejects.toThrow(); // a DRAFT cannot be retired
    expect((await approve(v.id)).status).toBe('APPROVED');
  });

  it('once published nothing changes: not the version, not requirements, controls or questions', async () => {
    const v = await draftVersion();
    await approve(v.id);
    await expect(
      owner.catalogueVersion.update({ where: { id: v.id }, data: { legalSourceNote: 'x' } }),
    ).rejects.toThrow();
    await expect(
      owner.catalogueVersion.update({ where: { id: v.id }, data: { status: 'DRAFT' } }),
    ).rejects.toThrow();
    await expect(owner.catalogueVersion.delete({ where: { id: v.id } })).rejects.toThrow();
    const req = await owner.requirement.findFirstOrThrow({ where: { catalogueVersionId: v.id } });
    await expect(
      owner.requirement.update({ where: { id: req.id }, data: { title: 'x' } }),
    ).rejects.toThrow(/frozen/);
    await expect(owner.requirement.delete({ where: { id: req.id } })).rejects.toThrow(/frozen/);
    await expect(
      owner.requirement.create({
        data: {
          catalogueVersionId: v.id,
          reference: 'TEST-REQ-2',
          title: 'x',
          summary: 'x',
          sourceCitation: 'x',
          conditionKeys: [],
        },
      }),
    ).rejects.toThrow(/frozen/);
    await expect(
      owner.controlDefinition.create({
        data: {
          catalogueVersionId: v.id,
          code: 'TEST-CTL-9',
          title: 'x',
          description: 'x',
          category: 'x',
          evidenceCriteria: [],
          conditionKeys: [],
        },
      }),
    ).rejects.toThrow(/frozen/);
    await expect(
      owner.applicabilityQuestion.create({
        data: { catalogueVersionId: v.id, key: 'TEST-Q-9', text: 'x', answerType: 'BOOLEAN' },
      }),
    ).rejects.toThrow(/frozen/);

    // Retiring is the only move; after that it is frozen for good.
    await owner.catalogueVersion.update({ where: { id: v.id }, data: { status: 'RETIRED' } });
    await expect(
      owner.catalogueVersion.update({ where: { id: v.id }, data: { status: 'APPROVED' } }),
    ).rejects.toThrow();
  });

  it('retiring cannot also change another column', async () => {
    const v = await draftVersion();
    await approve(v.id);
    await expect(
      owner.catalogueVersion.update({
        where: { id: v.id },
        data: { status: 'RETIRED', legalSourceNote: 'sneaky' },
      }),
    ).rejects.toThrow();
  });
});

describe('assessments pin only an approved catalogue version', () => {
  const assessment = (tenantId: string, catalogueVersionId: string, version = 1) =>
    owner.assessment.create({
      data: {
        tenantId,
        catalogueVersionId,
        type: 'DPDP_READINESS',
        title: 'Synthetic assessment',
        version,
        startedById: userId,
      },
    });

  it('refuses a DRAFT or RETIRED version and accepts an APPROVED one', async () => {
    const v = await draftVersion();
    await expect(assessment(tenantA, v.id)).rejects.toThrow();
    await approve(v.id);
    expect((await assessment(tenantA, v.id)).catalogueVersionId).toBe(v.id);
    await owner.catalogueVersion.update({ where: { id: v.id }, data: { status: 'RETIRED' } });
    await expect(assessment(tenantA, v.id, 2)).rejects.toThrow();
  });
});

describe('generated tasks are unique per control (dedupe_key)', () => {
  const task = (tenantId: string, dedupeKey: string | null) =>
    owner.task.create({ data: { tenantId, title: 'Synthetic task', dedupeKey } });

  it('the same key twice in one tenant is refused; another tenant or no key is fine', async () => {
    const key = `control:${crypto.randomUUID()}`;
    await task(tenantA, key);
    await expect(task(tenantA, key)).rejects.toThrow();
    await task(tenantB, key);
    await task(tenantA, null);
    await task(tenantA, null);
  });
});

describe('Rule 6 tag', () => {
  it('accepts a to g, null, and nothing else', async () => {
    const v = await draftVersion();
    const control = (code: string, rule6Clause: string | null) =>
      owner.controlDefinition.create({
        data: {
          catalogueVersionId: v.id,
          code,
          title: 'Synthetic control',
          description: 'Synthetic.',
          category: 'TEST',
          evidenceCriteria: [],
          conditionKeys: [],
          rule6Clause,
        },
      });
    await control('TEST-CTL-A', 'a');
    await control('TEST-CTL-G', 'g');
    await control('TEST-CTL-N', null);
    await expect(control('TEST-CTL-H', 'h')).rejects.toThrow(/ck_control_def_rule6_clause/);
    await expect(control('TEST-CTL-U', 'A')).rejects.toThrow(/ck_control_def_rule6_clause/);
  });
});
