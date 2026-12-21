/**
 * Control separation of duties below the application (trg_controls_review_guard, product owner decision
 * 21 Dec 2026). Writes run as the runtime role (dpdp_app) through withTenant, so the session user
 * (app.user_id) is the one a real request would set; a few run as the owner role, which has no session
 * user. Synthetic data only.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { withTenant, type TenantContext } from '../src/index.js';
import { mintTenantContext } from '../src/internal.js';
import {
  createOwnerClient,
  seedMembership,
  seedTenant,
  seedUser,
  type OwnerClient,
} from '../test-support/index.js';

let owner: OwnerClient;
let adminId: string;
let officerId: string;
let twoApprovers: string; // CLIENT_ADMIN + PRIVACY_OFFICER
let oneApprover: string; // CLIENT_ADMIN only
let definitionId: string;
let catalogueVersionId: string;

const session = (tenantId: string, userId: string): TenantContext =>
  mintTenantContext({
    tenantId,
    userId,
    actorType: 'USER',
    actorId: userId,
    source: 'session',
    requestId: randomUUID(),
    ipHash: null,
    userAgentHash: null,
  });

/** As a signed-in person of the workspace, exactly as the API does it. */
const asPerson = (tenantId: string, userId: string, id: string, data: Record<string, unknown>) =>
  withTenant(session(tenantId, userId), (db) => db.control.update({ where: { id }, data }));

const row = (id: string) => owner.control.findUniqueOrThrow({ where: { id } });

/** A new control of the workspace's assessment, in review, submitted by `submitter`. */
async function inReview(tenantId: string, submitter: string) {
  const assessment = await owner.assessment.create({
    data: {
      tenantId,
      catalogueVersionId,
      type: 'DPDP_READINESS',
      title: 'Synthetic assessment',
      version: Math.floor(Math.random() * 1_000_000) + 1,
      startedById: submitter,
    },
  });
  const control = await owner.control.create({
    data: {
      tenantId,
      assessmentId: assessment.id,
      controlDefinitionId: definitionId,
      applicability: 'APPLICABLE',
    },
  });
  await asPerson(tenantId, submitter, control.id, { status: 'IN_REVIEW' });
  return control.id;
}

beforeAll(async () => {
  owner = createOwnerClient(inject('dbUrls').owner);
  adminId = (await seedUser(owner)).id;
  officerId = (await seedUser(owner)).id;
  twoApprovers = (await seedTenant(owner, adminId)).id;
  await seedMembership(owner, twoApprovers, adminId, 'CLIENT_ADMIN');
  await seedMembership(owner, twoApprovers, officerId, 'PRIVACY_OFFICER');
  oneApprover = (await seedTenant(owner, adminId)).id;
  await seedMembership(owner, oneApprover, adminId, 'CLIENT_ADMIN');

  const framework = await owner.regulatoryFramework.create({
    data: { code: `TEST-FW-${randomBytes(4).toString('hex')}`, name: 'Synthetic framework' },
  });
  const version = await owner.catalogueVersion.create({
    data: { frameworkId: framework.id, version: '1', legalSourceNote: 'Synthetic note.' },
  });
  catalogueVersionId = version.id;
  definitionId = (
    await owner.controlDefinition.create({
      data: {
        catalogueVersionId,
        code: 'TEST-CTL-1',
        title: 'Synthetic control',
        description: 'Synthetic.',
        category: 'TEST',
        evidenceCriteria: [],
        conditionKeys: [],
      },
    })
  ).id;
  await owner.catalogueVersion.update({
    where: { id: catalogueVersionId },
    data: { status: 'APPROVED', approvedById: adminId, approvedAt: new Date() },
  });
});
afterAll(async () => {
  await owner.$disconnect();
});

describe('who submitted and who verified (trigger)', () => {
  it('records the submitter from the session user', async () => {
    const id = await inReview(twoApprovers, adminId);
    expect(await row(id)).toMatchObject({
      status: 'IN_REVIEW',
      reviewSubmittedById: adminId,
      verifiedById: null,
      selfVerified: false,
    });
  });

  it('rejects a direct same-user verification in a workspace with two approvers, confirmed or not', async () => {
    const id = await inReview(twoApprovers, adminId);
    for (const data of [
      { status: 'VERIFIED', verifiedAt: new Date() },
      { status: 'VERIFIED', verifiedAt: new Date(), selfVerified: true },
    ]) {
      await expect(asPerson(twoApprovers, adminId, id, data)).rejects.toThrow(
        /verifier_must_differ/,
      );
    }
    expect((await row(id)).status).toBe('IN_REVIEW');
  });

  it('lets another person verify and records both people', async () => {
    const id = await inReview(twoApprovers, adminId);
    await asPerson(twoApprovers, officerId, id, { status: 'VERIFIED', verifiedAt: new Date() });
    expect(await row(id)).toMatchObject({
      status: 'VERIFIED',
      reviewSubmittedById: adminId,
      verifiedById: officerId,
      selfVerified: false,
    });
  });

  it('refuses self_verified from anyone but the submitter', async () => {
    const id = await inReview(twoApprovers, adminId);
    await expect(
      asPerson(twoApprovers, officerId, id, {
        status: 'VERIFIED',
        verifiedAt: new Date(),
        selfVerified: true,
      }),
    ).rejects.toThrow(/self_verified/);
  });

  it('in a one-approver workspace allows self-verification only when confirmed, and records it', async () => {
    const id = await inReview(oneApprover, adminId);
    await expect(
      asPerson(oneApprover, adminId, id, { status: 'VERIFIED', verifiedAt: new Date() }),
    ).rejects.toThrow(/self_verification_unconfirmed/);
    await asPerson(oneApprover, adminId, id, {
      status: 'VERIFIED',
      verifiedAt: new Date(),
      selfVerified: true,
    });
    expect(await row(id)).toMatchObject({
      verifiedById: adminId,
      reviewSubmittedById: adminId,
      selfVerified: true,
    });
  });

  it('never takes the person columns from the caller', async () => {
    const id = await inReview(twoApprovers, adminId);
    // Claiming someone else verified it, or rewriting who submitted it, is refused.
    await expect(
      asPerson(twoApprovers, adminId, id, {
        status: 'VERIFIED',
        verifiedAt: new Date(),
        verifiedById: officerId,
      }),
    ).rejects.toThrow(/recorded by the database/);
    await expect(
      asPerson(twoApprovers, adminId, id, { reviewSubmittedById: officerId }),
    ).rejects.toThrow(/recorded by the database/);
    await expect(
      owner.control.update({ where: { id }, data: { reviewSubmittedById: officerId } }),
    ).rejects.toThrow(/recorded by the database/);
    expect((await row(id)).reviewSubmittedById).toBe(adminId);
  });

  it('a verification needs a session user: the owner role cannot verify directly', async () => {
    const id = await inReview(twoApprovers, adminId);
    await expect(
      owner.control.update({
        where: { id },
        data: { status: 'VERIFIED', verifiedAt: new Date() },
      }),
    ).rejects.toThrow(/signed-in person/);
  });

  it('a control cannot be created VERIFIED or EXPIRED', async () => {
    const assessment = await owner.assessment.create({
      data: {
        tenantId: twoApprovers,
        catalogueVersionId,
        type: 'DPDP_READINESS',
        title: 'Synthetic assessment',
        version: Math.floor(Math.random() * 1_000_000) + 1,
        startedById: adminId,
      },
    });
    for (const status of ['VERIFIED', 'EXPIRED'] as const) {
      await expect(
        owner.control.create({
          data: {
            tenantId: twoApprovers,
            assessmentId: assessment.id,
            controlDefinitionId: definitionId,
            applicability: 'APPLICABLE',
            status,
            verifiedAt: new Date(),
          },
        }),
      ).rejects.toThrow(/verified only through review/);
    }
  });

  it('back in review the verifier is cleared; the system keeps the last person who submitted it', async () => {
    const id = await inReview(twoApprovers, adminId);
    await asPerson(twoApprovers, officerId, id, { status: 'VERIFIED', verifiedAt: new Date() });
    // The system (no session user), e.g. evidence rejected, puts it back in review.
    await owner.control.update({ where: { id }, data: { status: 'IN_REVIEW' } });
    expect(await row(id)).toMatchObject({
      reviewSubmittedById: adminId,
      verifiedById: null,
      selfVerified: false,
    });
    // ... so the original submitter still cannot verify it.
    await expect(
      asPerson(twoApprovers, adminId, id, { status: 'VERIFIED', verifiedAt: new Date() }),
    ).rejects.toThrow(/verifier_must_differ/);
    // Expiry keeps the record of the verification it expired from.
    await asPerson(twoApprovers, officerId, id, { status: 'VERIFIED', verifiedAt: new Date() });
    await owner.control.update({ where: { id }, data: { status: 'EXPIRED' } });
    expect(await row(id)).toMatchObject({ status: 'EXPIRED', verifiedById: officerId });
  });
});
