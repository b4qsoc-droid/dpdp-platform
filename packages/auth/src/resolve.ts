/**
 * Credential -> context resolution. The tenant is derived ONLY from:
 *   - the session's selected tenant, re-checked against an ACTIVE membership on every request;
 *   - an API key (prefix lookup + constant-time secret check);
 *   - a site key, plus an Origin that is a VERIFIED domain of that application.
 * Never from the request body, path or query.
 */
import { parseApiKey, verifyApiKeySecret, type LookupHasher } from '@dpdp/crypto';
import { withPlatform, withTenant, writeAuditEvent, writePlatformAuditEvent } from '@dpdp/database';
import {
  findActivePlatformStaff,
  isVerifiedApplicationDomain,
  loadActiveMembership,
  loadBillingForTenant,
  loadSupportAccess,
  mintPlatformContext,
  mintTenantContext,
  resolveApiKeyPrefix,
  resolvePrivacyCentreSlug,
  resolveSiteKey,
} from '@dpdp/database/internal';
import type { Auth } from './auth.js';
import type {
  ApiKeyRequestContext,
  PlatformRequestContext,
  PrivacyCentreRequestContext,
  SessionInfo,
  SiteKeyRequestContext,
  TenantRequestContext,
} from './context.js';
import type { AuthEnv } from './env.js';
import { parseOrigin } from './cors.js';
import { HttpError, forbidden, notFound, unauthenticated } from './errors.js';
import { sessionActivity } from './session-policy.js';

export interface ResolverDeps {
  auth: Auth;
  env: AuthEnv;
  hasher: LookupHasher;
}

export interface ResolvedSession {
  session: SessionInfo;
  /** Refreshed session cookie (sliding idle timeout); forward it on the response. */
  setCookie: string[];
}

/** First address of X-Forwarded-For. Production must run behind a proxy that overwrites it. */
export function clientIp(request: Request): string | null {
  const forwarded = request.headers.get('x-forwarded-for');
  const first = forwarded?.split(',')[0]?.trim();
  return first ? first : null;
}

/** Pseudonymous HMACs of the client IP and user agent, for audit and acceptance rows. */
export function requestHashes(request: Request, hasher: LookupHasher) {
  const ip = clientIp(request);
  const ua = request.headers.get('user-agent');
  return {
    ipHash: ip ? hasher.hash('ip', ip) : null,
    userAgentHash: ua ? hasher.hash('user_agent', ua) : null,
  };
}

/** Validates the session cookie and applies the absolute and idle session limits. */
export async function resolveSession(
  { auth, env }: ResolverDeps,
  request: Request,
): Promise<ResolvedSession | null> {
  const { headers, response } = await auth.api.getSession({
    headers: request.headers,
    returnHeaders: true,
  });
  if (!response) return null;
  const { session, user } = response;
  const createdAt = new Date(session.createdAt);
  // Better Auth's before-hook applies the same policy; checked again here (defence in depth).
  const activity = sessionActivity(session, env);
  if (activity === 'idle_expired' || activity === 'absolute_expired') {
    const ctx = await auth.$context;
    await ctx.internalAdapter.deleteSession(session.token);
    return null;
  }
  if (activity === 'touch') {
    const ctx = await auth.$context;
    await ctx.internalAdapter.updateSession(session.token, { updatedAt: new Date() });
  }
  const mfaVerifiedAt = (session as { mfaVerifiedAt?: Date | string | null }).mfaVerifiedAt ?? null;
  const activeTenantId = (session as { activeTenantId?: string | null }).activeTenantId ?? null;
  const twoFactorEnabled = Boolean(
    (user as { twoFactorEnabled?: boolean | null }).twoFactorEnabled,
  );
  return {
    session: Object.freeze({
      userId: user.id,
      sessionId: session.id,
      sessionToken: session.token,
      email: user.email,
      emailVerified: user.emailVerified,
      twoFactorEnabled,
      mfa: twoFactorEnabled && mfaVerifiedAt !== null,
      activeTenantId,
      createdAt,
      expiresAt: new Date(session.expiresAt),
    }),
    setCookie: headers.getSetCookie(),
  };
}

export async function resolveTenantContext(
  { hasher }: ResolverDeps,
  session: SessionInfo,
  request: Request,
  requestId: string,
): Promise<TenantRequestContext> {
  if (!session.activeTenantId) {
    throw new HttpError(
      409,
      'tenant_not_selected',
      'Select a workspace first (PUT /api/v1/session/tenant)',
    );
  }
  const membership = await loadActiveMembership(session.userId, session.activeTenantId);
  if (!membership) {
    return buildSupportContext({ hasher }, session, session.activeTenantId, request, requestId);
  }
  const db = mintTenantContext({
    tenantId: membership.tenantId,
    userId: session.userId,
    actorType: 'USER',
    actorId: session.userId,
    source: 'session',
    requestId,
    ...requestHashes(request, hasher),
  });
  return Object.freeze({
    kind: 'tenant',
    requestId,
    session,
    db,
    tenantId: membership.tenantId,
    userId: session.userId,
    membershipId: membership.membershipId,
    role: membership.role,
    scopes: Object.freeze(membership.scopes),
    tenantStatus: membership.tenantStatus,
    billing: membership.billing,
    support: null,
    mfa: session.mfa,
  });
}

/**
 * No membership in the selected workspace. Only active platform staff with an APPROVED, unexpired,
 * unrevoked support grant for exactly that workspace get a context (read-only unless the tenant's
 * admin allowed writes). Everyone else is refused, and staff without a grant get a plain 404: the
 * workspace is not theirs to see.
 */
export async function buildSupportContext(
  { hasher }: Pick<ResolverDeps, 'hasher'>,
  session: SessionInfo,
  tenantId: string,
  request: Request,
  requestId: string,
): Promise<TenantRequestContext> {
  const staff = await findActivePlatformStaff(session.userId);
  if (!staff) {
    throw forbidden(
      'no_active_membership',
      'You are not an active member of the selected workspace',
    );
  }
  const access = await loadSupportAccess(session.userId, tenantId);
  if (!access) throw notFound();
  const hashes = requestHashes(request, hasher);
  const db = mintTenantContext({
    tenantId: access.tenantId,
    userId: session.userId,
    actorType: 'PLATFORM_STAFF',
    actorId: session.userId,
    source: 'session',
    requestId,
    ...hashes,
  });
  const platform = mintPlatformContext({
    userId: session.userId,
    staffId: staff.staffId,
    role: staff.role,
    requestId,
    ipHash: hashes.ipHash,
  });
  return Object.freeze({
    kind: 'tenant',
    requestId,
    session,
    db,
    tenantId: access.tenantId,
    userId: session.userId,
    membershipId: null,
    role: null,
    scopes: Object.freeze([]),
    tenantStatus: access.tenantStatus,
    billing: access.billing,
    support: Object.freeze({ grantId: access.grantId, allowWrite: access.allowWrite, platform }),
    mfa: session.mfa,
  });
}

/**
 * Every request staff make inside a tenant is written to the platform ledger BEFORE the handler
 * runs, so access without an audit row cannot happen (a failed write fails the request).
 */
export async function recordSupportUse(
  ctx: TenantRequestContext,
  method: string,
  routePattern: string,
): Promise<void> {
  if (!ctx.support) return;
  const support = ctx.support;
  const metadata = { method, route: routePattern, allowWrite: support.allowWrite };
  await withPlatform(support.platform, (db) =>
    writePlatformAuditEvent(db, support.platform, {
      action: 'support_access.used',
      targetType: 'support_access_grant',
      targetId: support.grantId,
      tenantRef: ctx.tenantId,
      metadata,
    }),
  );
  await withTenant(ctx.db, (db) =>
    writeAuditEvent(db, ctx.db, {
      action: 'support_access.used',
      targetType: 'support_access_grant',
      targetId: support.grantId,
      metadata,
    }),
  );
}

export async function resolvePlatformContext(
  { hasher }: ResolverDeps,
  session: SessionInfo,
  request: Request,
  requestId: string,
): Promise<PlatformRequestContext> {
  const staff = await findActivePlatformStaff(session.userId);
  if (!staff) throw forbidden('not_platform_staff', 'Platform operator access only');
  const platform = mintPlatformContext({
    userId: session.userId,
    staffId: staff.staffId,
    role: staff.role,
    requestId,
    ipHash: requestHashes(request, hasher).ipHash,
  });
  return Object.freeze({
    kind: 'platform',
    requestId,
    session,
    platform,
    staffRole: staff.role,
    mfa: session.mfa,
  });
}

/** Authorization: Bearer dpdp_<env>_<prefix>_<secret>  (or X-API-Key). */
export async function resolveApiKeyContext(
  { hasher }: ResolverDeps,
  request: Request,
  requestId: string,
): Promise<ApiKeyRequestContext> {
  const header = request.headers.get('authorization');
  const raw = header?.startsWith('Bearer ')
    ? header.slice(7).trim()
    : request.headers.get('x-api-key')?.trim();
  const parsed = raw ? parseApiKey(raw) : null;
  if (!parsed) throw unauthenticated('A valid API key is required');
  const key = await resolveApiKeyPrefix(parsed.prefix);
  // Same error for unknown, wrong secret, revoked and expired keys.
  const invalid = unauthenticated('A valid API key is required');
  if (!key) throw invalid;
  if (!verifyApiKeySecret(parsed.secret, key.secretHash, hasher)) throw invalid;
  if (key.revokedAt || (key.expiresAt && key.expiresAt.getTime() <= Date.now())) throw invalid;
  if (key.tenantStatus === 'CLOSED') throw invalid;
  const db = mintTenantContext({
    tenantId: key.tenantId,
    userId: null,
    actorType: 'API_KEY',
    actorId: key.apiKeyId,
    source: 'api_key',
    requestId,
    ...requestHashes(request, hasher),
  });
  return Object.freeze({
    kind: 'api_key',
    requestId,
    db,
    tenantId: key.tenantId,
    apiKeyId: key.apiKeyId,
    applicationId: key.applicationId,
    scopes: new Set(key.scopes),
    tenantStatus: key.tenantStatus,
    billing: await loadBillingForTenant(key.tenantId),
  });
}

/** X-Site-Key header plus an Origin that is a VERIFIED domain of the same application. */
export async function resolveSiteKeyContext(
  { hasher }: ResolverDeps,
  request: Request,
  requestId: string,
): Promise<SiteKeyRequestContext> {
  const siteKey = request.headers.get('x-site-key');
  if (!siteKey) throw unauthenticated('A site key is required');
  const app = await resolveSiteKey(siteKey);
  if (!app || app.applicationStatus !== 'ACTIVE' || app.tenantStatus === 'CLOSED') {
    throw unauthenticated('Unknown or disabled site key');
  }
  // A browser sends exactly `scheme://host[:port]`: anything else (a path, userinfo, "null") is not an Origin.
  const origin = parseOrigin(request.headers.get('origin'));
  if (
    !origin ||
    !(await isVerifiedApplicationDomain(app.tenantId, app.applicationId, origin.hostname))
  ) {
    throw forbidden('origin_not_verified', 'Origin is not a verified domain for this site key');
  }
  const db = mintTenantContext({
    tenantId: app.tenantId,
    userId: null,
    actorType: 'WEB_SDK',
    actorId: app.applicationId,
    source: 'site_key',
    requestId,
    ...requestHashes(request, hasher),
  });
  return Object.freeze({
    kind: 'site_key',
    requestId,
    db,
    tenantId: app.tenantId,
    applicationId: app.applicationId,
    origin: origin.origin,
    tenantStatus: app.tenantStatus,
    billing: await loadBillingForTenant(app.tenantId),
  });
}

/**
 * Public privacy centre: the tenant is derived from the slug only. Returns null for an unknown slug
 * or a closed tenant; callers must answer unpublished and unknown identically (404). Suspended
 * tenants stay reachable: Data Principal rights are essential.
 */
export async function resolvePrivacyCentreContext(
  { hasher }: Pick<ResolverDeps, 'hasher'>,
  slug: string,
  request: Request,
  requestId: string,
): Promise<PrivacyCentreRequestContext | null> {
  const centre = await resolvePrivacyCentreSlug(slug);
  if (!centre || centre.tenantStatus === 'CLOSED') return null;
  const db = mintTenantContext({
    tenantId: centre.tenantId,
    userId: null,
    actorType: 'DATA_PRINCIPAL',
    actorId: null,
    source: 'privacy_centre',
    requestId,
    ...requestHashes(request, hasher),
  });
  return Object.freeze({
    kind: 'privacy_centre',
    requestId,
    db,
    tenantId: centre.tenantId,
    privacyCentreId: centre.privacyCentreId,
    isPublished: centre.isPublished,
    tenantStatus: centre.tenantStatus,
  });
}
