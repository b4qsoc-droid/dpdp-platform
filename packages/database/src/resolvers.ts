/**
 * INTERNAL pre-context lookups used by packages/auth to derive a tenant from a trusted
 * credential (session membership, API key, site key). Exported only via
 * "@dpdp/database/internal".
 */
import { getClient } from './clients.js';
import { isUuid } from './context.js';
import type {
  MembershipRole,
  MembershipScopeType,
  PlatformRole,
  TenantStatus,
} from './generated/prisma/enums.js';

export interface MembershipScopeRow {
  type: MembershipScopeType;
  value: string;
}

export interface SessionMembership {
  membershipId: string;
  role: MembershipRole;
  tenantId: string;
  tenantStatus: TenantStatus;
  scopes: MembershipScopeRow[];
  /** Enabled feature keys, e.g. "module.consent". Plan entitlements + unexpired overrides. */
  entitlements: string[];
}

/**
 * Loads the user's ACTIVE membership in `tenantId` with scopes and entitlements, or null when
 * there is no active membership (unknown tenant, other tenant, suspended or revoked membership).
 */
export async function loadActiveMembership(
  userId: string,
  tenantId: string,
): Promise<SessionMembership | null> {
  if (!isUuid(userId) || !isUuid(tenantId)) return null;
  const now = new Date();
  return getClient('app').$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true), set_config('app.user_id', ${userId}, true)`;
    const membership = await tx.membership.findUnique({
      where: { tenantId_userId: { tenantId, userId } },
      select: {
        id: true,
        role: true,
        status: true,
        tenant: { select: { status: true } },
        scopes: { select: { scopeType: true, scopeValue: true, expiresAt: true } },
      },
    });
    if (!membership || membership.status !== 'ACTIVE') return null;

    const subscription = await tx.subscription.findFirst({
      where: {
        tenantId,
        status: { in: ['TRIALING', 'ACTIVE'] },
        startsAt: { lte: now },
        AND: [
          { OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gt: now } }] },
          { OR: [{ status: 'ACTIVE' }, { trialEndsAt: null }, { trialEndsAt: { gt: now } }] },
        ],
      },
      orderBy: { startsAt: 'desc' },
      select: {
        plan: {
          select: { isActive: true, entitlements: { select: { featureKey: true, enabled: true } } },
        },
      },
    });
    const enabled = new Set<string>();
    if (subscription?.plan.isActive) {
      for (const e of subscription.plan.entitlements) if (e.enabled) enabled.add(e.featureKey);
    }
    const overrides = await tx.entitlementOverride.findMany({
      where: { tenantId, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      select: { featureKey: true, enabled: true },
    });
    for (const o of overrides) {
      if (o.enabled) enabled.add(o.featureKey);
      else enabled.delete(o.featureKey);
    }

    return {
      membershipId: membership.id,
      role: membership.role,
      tenantId,
      tenantStatus: membership.tenant.status,
      scopes: membership.scopes
        .filter((s) => s.expiresAt === null || s.expiresAt > now)
        .map((s) => ({ type: s.scopeType, value: s.scopeValue })),
      entitlements: [...enabled].sort(),
    };
  });
}

export interface ResolvedApiKey {
  tenantId: string;
  apiKeyId: string;
  applicationId: string | null;
  secretHash: string;
  scopes: string[];
  expiresAt: Date | null;
  revokedAt: Date | null;
  tenantStatus: TenantStatus;
}

/** Looks up an API key by its public prefix (SECURITY DEFINER resolver). */
export async function resolveApiKeyPrefix(prefix: string): Promise<ResolvedApiKey | null> {
  if (!/^[0-9a-f]{16}$/.test(prefix)) return null;
  const rows = await getClient('app').$queryRaw<
    {
      tenant_id: string;
      api_key_id: string;
      application_id: string | null;
      secret_hash: string;
      scopes: string[];
      expires_at: Date | null;
      revoked_at: Date | null;
      tenant_status: TenantStatus;
    }[]
  >`SELECT * FROM app_resolve_api_key(${prefix})`;
  const r = rows[0];
  if (!r) return null;
  return {
    tenantId: r.tenant_id,
    apiKeyId: r.api_key_id,
    applicationId: r.application_id,
    secretHash: r.secret_hash,
    scopes: r.scopes,
    expiresAt: r.expires_at,
    revokedAt: r.revoked_at,
    tenantStatus: r.tenant_status,
  };
}

export interface ResolvedSiteKey {
  tenantId: string;
  applicationId: string;
  environment: string;
  applicationStatus: string;
  tenantStatus: TenantStatus;
}

export async function resolveSiteKey(siteKey: string): Promise<ResolvedSiteKey | null> {
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(siteKey)) return null;
  const rows = await getClient('app').$queryRaw<
    {
      tenant_id: string;
      application_id: string;
      environment: string;
      application_status: string;
      tenant_status: TenantStatus;
    }[]
  >`SELECT * FROM app_resolve_site_key(${siteKey})`;
  const r = rows[0];
  if (!r) return null;
  return {
    tenantId: r.tenant_id,
    applicationId: r.application_id,
    environment: r.environment,
    applicationStatus: r.application_status,
    tenantStatus: r.tenant_status,
  };
}

/** True when `hostname` is a VERIFIED domain of the application (checked under the tenant's RLS context). */
export async function isVerifiedApplicationDomain(
  tenantId: string,
  applicationId: string,
  hostname: string,
): Promise<boolean> {
  if (!isUuid(tenantId) || !isUuid(applicationId)) return false;
  return getClient('app').$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true), set_config('app.user_id', '', true)`;
    const domain = await tx.applicationDomain.findFirst({
      where: { applicationId, hostname: hostname.toLowerCase(), status: 'VERIFIED' },
      select: { id: true },
    });
    return domain !== null;
  });
}

export interface ResolvedInvitation {
  tenantId: string;
  invitationId: string;
  email: string;
  role: MembershipRole;
  status: string;
  expiresAt: Date;
}

/**
 * Finds an invitation by the SHA-256 hash of its token (SECURITY DEFINER resolver). The tenant is
 * derived from the stored invitation, never from the request. Callers must still compare the
 * invited email with the signed-in user before using the result.
 */
export async function resolveInvitationTokenHash(
  tokenHash: string,
): Promise<ResolvedInvitation | null> {
  if (!/^[0-9a-f]{64}$/.test(tokenHash)) return null;
  const rows = await getClient('app').$queryRaw<
    {
      tenant_id: string;
      invitation_id: string;
      email: string;
      role: MembershipRole;
      status: string;
      expires_at: Date;
    }[]
  >`SELECT * FROM app_resolve_invitation(${tokenHash})`;
  const r = rows[0];
  if (!r) return null;
  return {
    tenantId: r.tenant_id,
    invitationId: r.invitation_id,
    email: r.email,
    role: r.role,
    status: r.status,
    expiresAt: r.expires_at,
  };
}

export interface ActivePlatformStaff {
  staffId: string;
  role: PlatformRole;
}

export async function findActivePlatformStaff(userId: string): Promise<ActivePlatformStaff | null> {
  if (!isUuid(userId)) return null;
  const staff = await getClient('platform').platformStaff.findUnique({
    where: { userId },
    select: { id: true, role: true, isActive: true },
  });
  return staff?.isActive ? { staffId: staff.id, role: staff.role } : null;
}
