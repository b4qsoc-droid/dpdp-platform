/**
 * Test-only seeding through the OWNER role (bypasses RLS). Synthetic data only.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import type {
  MembershipRole,
  MembershipStatus,
  PlatformRole,
  TenantStatus,
} from '../src/generated/prisma/enums.js';

export type OwnerClient = PrismaClient;

export function createOwnerClient(url: string): OwnerClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
}

const suffix = () => randomBytes(4).toString('hex');

export async function seedUser(
  owner: OwnerClient,
  opts: { email?: string; twoFactorEnabled?: boolean } = {},
) {
  return owner.user.create({
    data: {
      name: 'Synthetic User',
      email: opts.email ?? `user-${suffix()}@example.test`,
      emailVerified: true,
      twoFactorEnabled: opts.twoFactorEnabled ?? false,
    },
  });
}

export async function seedTenant(
  owner: OwnerClient,
  createdById: string,
  status: TenantStatus = 'ACTIVE',
) {
  const s = suffix();
  return owner.tenant.create({
    data: {
      slug: `t-${s}`,
      name: `Tenant ${s}`,
      status,
      provisioningKey: randomUUID(),
      createdById,
    },
  });
}

export async function seedMembership(
  owner: OwnerClient,
  tenantId: string,
  userId: string,
  role: MembershipRole,
  status: MembershipStatus = 'ACTIVE',
) {
  return owner.membership.create({
    data: { tenantId, userId, role, status, revokedAt: status === 'REVOKED' ? new Date() : null },
  });
}

/** A plan with the given enabled feature keys, and an ACTIVE subscription for the tenant. */
export async function seedSubscription(
  owner: OwnerClient,
  tenantId: string,
  featureKeys: string[],
) {
  const plan = await owner.plan.create({
    data: {
      code: `plan-${suffix()}`,
      name: 'Test plan',
      entitlements: { create: featureKeys.map((featureKey) => ({ featureKey, enabled: true })) },
    },
  });
  await owner.subscription.create({
    data: { tenantId, planId: plan.id, status: 'ACTIVE', startsAt: new Date(Date.now() - 60_000) },
  });
  return plan;
}

export async function seedPlatformStaff(
  owner: OwnerClient,
  userId: string,
  role: PlatformRole = 'OPERATOR',
  isActive = true,
) {
  return owner.platformStaff.create({ data: { userId, role, isActive } });
}

export async function seedApplication(
  owner: OwnerClient,
  tenantId: string,
  createdById: string,
  verifiedHost?: string,
) {
  const app = await owner.application.create({
    data: {
      tenantId,
      name: 'Test site',
      environment: 'DEVELOPMENT',
      siteKey: `sk_${randomBytes(12).toString('hex')}`,
      createdById,
    },
  });
  if (verifiedHost) {
    await owner.applicationDomain.create({
      data: {
        tenantId,
        applicationId: app.id,
        hostname: verifiedHost,
        method: 'DNS_TXT',
        verificationTokenHash: randomBytes(32).toString('hex'),
        status: 'VERIFIED',
        verifiedAt: new Date(),
      },
    });
  }
  return app;
}
