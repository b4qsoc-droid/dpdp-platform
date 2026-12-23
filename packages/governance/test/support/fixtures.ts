/** Synthetic tenants, users and contexts for governance tests. No real data. */
import { randomUUID } from 'node:crypto';
import { inject } from 'vitest';
import { tenantJobPayload, withTenantJob, type TenantContext } from '@dpdp/database';
import {
  auditSafeSuffix,
  createOwnerClient,
  seedMembership,
  seedSubscription,
  seedTenant,
  seedUser,
  type OwnerClient,
} from '@dpdp/database/test-support';

export interface TestTenant {
  tenantId: string;
  adminUserId: string;
  adminEmail: string;
}

export function ownerClient(): OwnerClient {
  return createOwnerClient(inject('dbUrls').owner);
}

export async function createTestTenant(owner: OwnerClient): Promise<TestTenant> {
  const admin = await seedUser(owner);
  const tenant = await seedTenant(owner, admin.id);
  await seedMembership(owner, tenant.id, admin.id, 'CLIENT_ADMIN');
  await seedSubscription(owner, tenant.id, ['module.ropa', 'module.inventory', 'module.retention']);
  return { tenantId: tenant.id, adminUserId: admin.id, adminEmail: admin.email };
}

/**
 * A tenant context for service tests. Minted by withTenantJob (the public, supported way to get
 * a context outside @dpdp/auth), so RLS applies exactly as in production.
 */
export async function tenantContextFor(tenantId: string): Promise<TenantContext> {
  return withTenantJob(
    { tenantId, requestId: randomUUID(), triggeredBy: null },
    async (_db, ctx) => ctx,
  );
}

export { tenantJobPayload };

let assessmentVersion = 0;

/** A VERIFIED control for a tenant (synthetic catalogue rows, test only). */
export async function seedVerifiedControl(owner: OwnerClient, tenantId: string, userId: string) {
  const code = `TEST-${auditSafeSuffix()}`;
  const framework = await owner.regulatoryFramework.create({
    data: { code: `FW-${code}`, name: 'Synthetic test framework' },
  });
  const catalogue = await owner.catalogueVersion.create({
    data: {
      frameworkId: framework.id,
      version: '0.0-test',
      legalSourceNote: 'Synthetic test data',
    },
  });
  const definition = await owner.controlDefinition.create({
    data: {
      catalogueVersionId: catalogue.id,
      code,
      title: 'Synthetic control',
      description: 'Test fixture, not a statutory requirement',
      category: 'TEST',
      evidenceCriteria: [],
    },
  });
  // An assessment may only pin an APPROVED version (immutable once approved), so approve last.
  await owner.catalogueVersion.update({
    where: { id: catalogue.id },
    data: { status: 'APPROVED', approvedById: userId, approvedAt: new Date() },
  });
  const assessment = await owner.assessment.create({
    data: {
      tenantId,
      catalogueVersionId: catalogue.id,
      type: 'GAP',
      title: 'Synthetic assessment',
      version: ++assessmentVersion,
      startedById: userId,
    },
  });
  // A control cannot be created VERIFIED (trg_controls_review_guard, 21 Dec 2026): it is verified only
  // through review, by a signed-in person. Create it in review, then verify it as `userId`, exactly as the
  // API does. The owner role created it with no session user, so no submitter is recorded and `userId`
  // may verify it without the self-verification confirmation.
  const inReview = await owner.control.create({
    data: {
      tenantId,
      assessmentId: assessment.id,
      controlDefinitionId: definition.id,
      applicability: 'APPLICABLE',
      status: 'IN_REVIEW',
    },
  });
  // The session user is app.user_id, set for the transaction as withTenant does (jobs have none).
  await owner.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.user_id', ${userId}, true)`;
    await tx.control.update({
      where: { id: inReview.id },
      data: { status: 'VERIFIED', verifiedAt: new Date() },
    });
  });
  return owner.control.findUniqueOrThrow({ where: { id: inReview.id } });
}
