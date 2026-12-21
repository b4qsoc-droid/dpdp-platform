/**
 * Shared set-up for the governance browser tests: synthetic workspaces and members, a synthetic
 * purpose, and the one stand-in this repository needs for the missing malware scanner. Synthetic
 * @example.test identities and TEST-* content only.
 */
import { randomUUID } from 'node:crypto';
import { withTenantJob, type MembershipRole } from '@dpdp/database';
import { seedMembership, seedTenant } from '@dpdp/database/test-support';
import { recordScanResult } from '@dpdp/governance';
import { createS3Storage, loadStorageConfig } from '@dpdp/storage';
import { expect, type Browser, type BrowserContext } from '@playwright/test';
import { BASE_URL, serverEnv } from './env';
import {
  createVerifiedUser,
  enrolMfaViaApi,
  newContext,
  ownerDb,
  signInViaApi,
  uniqueEmail,
} from './helpers';

export interface Member {
  context: BrowserContext;
  userId: string;
  email: string;
}

export async function createTenant(createdById: string): Promise<string> {
  const owner = ownerDb();
  const tenant = await seedTenant(owner, createdById, 'ACTIVE');
  const trial = await owner.plan.findUniqueOrThrow({ where: { code: 'TRIAL' } });
  await owner.subscription.create({
    data: {
      tenantId: tenant.id,
      planId: trial.id,
      status: 'TRIALING',
      startsAt: new Date(),
      trialEndsAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000),
    },
  });
  return tenant.id;
}

/** A signed-in synthetic user with a membership, the workspace selected, and MFA where the role needs it. */
export async function addMember(
  browser: Browser,
  tenantId: string | null,
  label: string,
  role: MembershipRole,
  createTenantFor?: boolean,
  opts: { auditScope?: string } = {},
): Promise<Member & { tenantId: string }> {
  const email = uniqueEmail(label);
  const context = await newContext(browser);
  const userId = await createVerifiedUser(context, email, `Synthetic ${label}`);
  await signInViaApi(context, email);
  if (role !== 'DEPARTMENT_OWNER') await enrolMfaViaApi(context);
  const id = createTenantFor ? await createTenant(userId) : tenantId!;
  const membership = await seedMembership(ownerDb(), id, userId, role);
  if (opts.auditScope) {
    await ownerDb().membershipScope.create({
      data: {
        tenantId: id,
        membershipId: membership.id,
        scopeType: 'AUDIT',
        scopeValue: opts.auditScope,
      },
    });
  }
  const select = await context.request.put('/api/v1/session/tenant', {
    headers: { origin: BASE_URL },
    data: { tenant_id: id },
  });
  expect(select.status()).toBe(200);
  return { context, userId, email, tenantId: id };
}

/** A synthetic consent-module purpose (D2's API is not served yet, so the id is seeded). */
export async function seedPurpose(tenantId: string): Promise<{ id: string; key: string }> {
  const key = `test_purpose_${randomUUID().slice(0, 8)}`;
  const purpose = await ownerDb().purpose.create({ data: { tenantId, key } });
  return { id: purpose.id, key };
}

/**
 * Stands in for the malware scanner, which does not exist in this repository: reports a file CLEAN
 * through the same service call the scanner worker will make (`recordScanResult`), which moves the
 * object from quarantine to the evidence bucket. Tests only; nothing in the app calls this.
 */
export async function markScanClean(tenantId: string, displayName: string): Promise<void> {
  // The service layer reads DATABASE_URL: aim it at the e2e database, never the development one.
  process.env.DATABASE_URL = serverEnv().DATABASE_URL;
  const file = await ownerDb().fileObject.findFirstOrThrow({
    where: { tenantId, displayName },
    orderBy: { createdAt: 'desc' },
  });
  const storage = createS3Storage(loadStorageConfig(process.env));
  await withTenantJob({ tenantId, requestId: randomUUID(), triggeredBy: null }, (db, ctx) =>
    recordScanResult(db, ctx, storage, file.id, 'CLEAN'),
  );
}
