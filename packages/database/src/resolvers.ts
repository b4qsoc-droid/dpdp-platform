/**
 * INTERNAL pre-context lookups used by packages/auth to derive a tenant from a trusted
 * credential (session membership, API key, site key). Exported only via
 * "@dpdp/database/internal".
 */
import { enabledKeys, loadTenantBilling, type TenantBilling } from './billing.js';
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
  /** Effective subscription and entitlement values (see billing.ts). */
  billing: TenantBilling;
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

    const billing = await loadTenantBilling(tx, tenantId, now);

    return {
      membershipId: membership.id,
      role: membership.role,
      tenantId,
      tenantStatus: membership.tenant.status,
      scopes: membership.scopes
        .filter((s) => s.expiresAt === null || s.expiresAt > now)
        .map((s) => ({ type: s.scopeType, value: s.scopeValue })),
      entitlements: enabledKeys(billing),
      billing,
    };
  });
}

export interface SupportAccess {
  grantId: string;
  tenantId: string;
  allowWrite: boolean;
  expiresAt: Date;
  tenantStatus: TenantStatus;
  entitlements: string[];
  billing: TenantBilling;
}

/**
 * The APPROVED, unexpired, unrevoked support grant that lets this platform staff member work inside
 * the tenant, or null. This is the ONLY way staff reach tenant data: the tenant id used afterwards
 * comes from this grant row (which the tenant's own admin approved), never from the request.
 */
export async function loadSupportAccess(
  userId: string,
  tenantId: string,
): Promise<SupportAccess | null> {
  if (!isUuid(userId) || !isUuid(tenantId)) return null;
  const now = new Date();
  const platform = getClient('platform');
  const staff = await platform.platformStaff.findUnique({
    where: { userId },
    select: { isActive: true },
  });
  if (!staff?.isActive) return null;
  const grant = await platform.supportAccessGrant.findFirst({
    where: {
      tenantId,
      staffUserId: userId,
      status: 'APPROVED',
      revokedAt: null,
      startsAt: { lte: now },
      expiresAt: { gt: now },
    },
    orderBy: { startsAt: 'desc' },
    select: { id: true, allowWrite: true, expiresAt: true },
  });
  if (!grant?.expiresAt) return null;
  return getClient('app').$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true), set_config('app.user_id', ${userId}, true)`;
    const tenant = await tx.tenant.findUnique({
      where: { id: tenantId },
      select: { status: true },
    });
    if (!tenant) return null;
    const billing = await loadTenantBilling(tx, tenantId, now);
    return {
      grantId: grant.id,
      tenantId,
      allowWrite: grant.allowWrite,
      expiresAt: grant.expiresAt!,
      tenantStatus: tenant.status,
      entitlements: enabledKeys(billing),
      billing,
    };
  });
}

/** Billing state for an API key or site key context (the tenant came from the credential). */
export async function loadBillingForTenant(tenantId: string): Promise<TenantBilling> {
  if (!isUuid(tenantId)) throw new Error('tenantId must be a UUID');
  return getClient('app').$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true), set_config('app.user_id', '', true)`;
    return loadTenantBilling(tx, tenantId);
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

/**
 * CORS preflight only: true when `hostname` is a VERIFIED domain of any ACTIVE application of an
 * open workspace. A boolean (SECURITY DEFINER function), because a preflight has no site key. The
 * real request is checked against its own application by `isVerifiedApplicationDomain`.
 */
export async function isVerifiedSdkHostname(hostname: string): Promise<boolean> {
  if (!/^[a-z0-9.-]{1,253}$/i.test(hostname)) return false;
  const rows = await getClient('app').$queryRaw<
    { ok: boolean }[]
  >`SELECT app_hostname_is_verified(${hostname.toLowerCase()}) AS ok`;
  return rows[0]?.ok === true;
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

export interface ResolvedPrivacyCentre {
  tenantId: string;
  privacyCentreId: string;
  isPublished: boolean;
  tenantStatus: TenantStatus;
}

/** Looks up a privacy centre by slug (SECURITY DEFINER resolver). The tenant comes from the stored row. */
export async function resolvePrivacyCentreSlug(
  slug: string,
): Promise<ResolvedPrivacyCentre | null> {
  if (!/^[a-z0-9-]{3,40}$/.test(slug)) return null;
  const rows = await getClient('app').$queryRaw<
    {
      tenant_id: string;
      privacy_centre_id: string;
      is_published: boolean;
      tenant_status: TenantStatus;
    }[]
  >`SELECT * FROM app_resolve_privacy_centre(${slug})`;
  const r = rows[0];
  if (!r) return null;
  return {
    tenantId: r.tenant_id,
    privacyCentreId: r.privacy_centre_id,
    isPublished: r.is_published,
    tenantStatus: r.tenant_status,
  };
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
