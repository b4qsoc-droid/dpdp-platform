/**
 * @dpdp/database/internal: ONLY for packages/auth (and this package's own tests and scripts).
 * ESLint (no-restricted-imports) blocks it everywhere else.
 *
 * Contains context minting, role-bound clients (the auth client is handed to Better Auth)
 * and pre-context resolvers.
 */
export { configureDatabase, disconnectDatabase, getClient, type DatabaseRole } from './clients.js';
export { mintPlatformContext, mintTenantContext, mintUserContext } from './context.js';
export {
  findActivePlatformStaff,
  isVerifiedApplicationDomain,
  isVerifiedSdkHostname,
  loadActiveMembership,
  loadBillingForTenant,
  loadSupportAccess,
  resolveApiKeyPrefix,
  resolveInvitationTokenHash,
  resolvePrivacyCentreSlug,
  resolveSiteKey,
  type ActivePlatformStaff,
  type MembershipScopeRow,
  type ResolvedApiKey,
  type ResolvedInvitation,
  type ResolvedPrivacyCentre,
  type ResolvedSiteKey,
  type SessionMembership,
  type SupportAccess,
} from './resolvers.js';
