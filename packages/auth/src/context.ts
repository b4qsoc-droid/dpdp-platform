import type {
  MembershipRole,
  MembershipScopeType,
  PlatformContext,
  PlatformRole,
  TenantBilling,
  TenantContext,
  TenantStatus,
} from '@dpdp/database';

/** The authenticated Better Auth session, reduced to what authorisation needs. */
export interface SessionInfo {
  readonly userId: string;
  readonly sessionId: string;
  readonly sessionToken: string;
  readonly email: string;
  readonly emailVerified: boolean;
  readonly twoFactorEnabled: boolean;
  /** True only if MFA is enrolled AND this session passed a second-factor check. */
  readonly mfa: boolean;
  readonly activeTenantId: string | null;
  readonly createdAt: Date;
  readonly expiresAt: Date;
}

export interface SessionRequestContext {
  readonly kind: 'session';
  readonly requestId: string;
  readonly session: SessionInfo;
}

/**
 * Present when platform staff work inside a tenant under an APPROVED, unexpired support grant
 * (instead of a membership). Read-only unless the tenant's own admin allowed writes.
 */
export interface SupportAccessInfo {
  readonly grantId: string;
  readonly allowWrite: boolean;
  /** For the platform-ledger entry written on every use. */
  readonly platform: PlatformContext;
}

export interface TenantRequestContext {
  readonly kind: 'tenant';
  readonly requestId: string;
  readonly session: SessionInfo;
  /** Pass to withTenant(). Minted from the session's verified membership (or support grant). */
  readonly db: TenantContext;
  readonly tenantId: string;
  readonly userId: string;
  /** Null for platform staff acting under a support grant. */
  readonly membershipId: string | null;
  /** Null for platform staff acting under a support grant: they have no tenant role. */
  readonly role: MembershipRole | null;
  readonly scopes: readonly { type: MembershipScopeType; value: string }[];
  readonly tenantStatus: TenantStatus;
  /** Effective subscription and entitlements, read on this request (see @dpdp/database billing). */
  readonly billing: TenantBilling;
  readonly support: SupportAccessInfo | null;
  readonly mfa: boolean;
}

export interface PlatformRequestContext {
  readonly kind: 'platform';
  readonly requestId: string;
  readonly session: SessionInfo;
  /** Pass to withPlatform(). */
  readonly platform: PlatformContext;
  readonly staffRole: PlatformRole;
  readonly mfa: boolean;
}

export interface ApiKeyRequestContext {
  readonly kind: 'api_key';
  readonly requestId: string;
  readonly db: TenantContext;
  readonly tenantId: string;
  readonly apiKeyId: string;
  readonly applicationId: string | null;
  readonly scopes: ReadonlySet<string>;
  readonly tenantStatus: TenantStatus;
  readonly billing: TenantBilling;
}

export interface SiteKeyRequestContext {
  readonly kind: 'site_key';
  readonly requestId: string;
  readonly db: TenantContext;
  readonly tenantId: string;
  readonly applicationId: string;
  readonly origin: string;
  readonly tenantStatus: TenantStatus;
  readonly billing: TenantBilling;
}

/** A public privacy-centre request: tenant derived from the slug, acts as a Data Principal. */
export interface PrivacyCentreRequestContext {
  readonly kind: 'privacy_centre';
  readonly requestId: string;
  readonly db: TenantContext;
  readonly tenantId: string;
  readonly privacyCentreId: string;
  readonly isPublished: boolean;
  readonly tenantStatus: TenantStatus;
}

export interface PublicRequestContext {
  readonly kind: 'public';
  readonly requestId: string;
}

export type AuthzContext =
  TenantRequestContext | PlatformRequestContext | ApiKeyRequestContext | SiteKeyRequestContext;
export type RequestContext = AuthzContext | SessionRequestContext | PublicRequestContext;
