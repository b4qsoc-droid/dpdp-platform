import type {
  MembershipRole,
  MembershipScopeType,
  PlatformContext,
  PlatformRole,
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

export interface TenantRequestContext {
  readonly kind: 'tenant';
  readonly requestId: string;
  readonly session: SessionInfo;
  /** Pass to withTenant(). Minted from the session's verified membership. */
  readonly db: TenantContext;
  readonly tenantId: string;
  readonly userId: string;
  readonly membershipId: string;
  readonly role: MembershipRole;
  readonly scopes: readonly { type: MembershipScopeType; value: string }[];
  readonly tenantStatus: TenantStatus;
  readonly entitlements: ReadonlySet<string>;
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
}

export interface SiteKeyRequestContext {
  readonly kind: 'site_key';
  readonly requestId: string;
  readonly db: TenantContext;
  readonly tenantId: string;
  readonly applicationId: string;
  readonly origin: string;
  readonly tenantStatus: TenantStatus;
}

export interface PublicRequestContext {
  readonly kind: 'public';
  readonly requestId: string;
}

export type AuthzContext =
  TenantRequestContext | PlatformRequestContext | ApiKeyRequestContext | SiteKeyRequestContext;
export type RequestContext = AuthzContext | SessionRequestContext | PublicRequestContext;
