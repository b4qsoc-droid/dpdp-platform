/**
 * @dpdp/database: public API for application code.
 *
 * There is deliberately no PrismaClient export. All access goes through:
 *   withTenant(ctx, db => …)      tenant workloads (RLS: app.tenant_id + app.user_id)
 *   withUser(ctx, db => …)        user's own memberships / tenant switcher
 *   withTenantJob(payload, …)     background workers (tenantId from the job payload)
 *   withPlatform(ctx, db => …)    Super Admin console (dpdp_platform role, no tenant data)
 *
 * Contexts are minted only by @dpdp/auth (session, API key, site key) or by withTenantJob.
 */
export { disconnectDatabase } from './clients.js';
export { pingDatabase } from './health.js';
export {
  TenantContextError,
  isUuid,
  type ContextSource,
  type PlatformContext,
  type TenantContext,
  type UserContext,
} from './context.js';
export {
  TenantJobError,
  systemJobPayload,
  tenantJobPayload,
  withPlatform,
  withTenant,
  withTenantJob,
  withUser,
  type PlatformDb,
  type TenantDb,
  type TenantJobPayload,
  type TransactionOptions,
  type UserDb,
} from './scoped.js';
export {
  computeBilling,
  effectiveSubscriptionStatus,
  enabledKeys,
  loadTenantBilling,
  type BillingSubscription,
  type EntitlementValue,
  type RawBilling,
  type TenantBilling,
} from './billing.js';
export { listPendingFileScans, type PendingFileScan } from './file-scans.js';
export {
  RelayError,
  backoffDelayMs,
  listCaseDueCandidates,
  listActiveTenantIds,
  listGovernanceReminderCandidates,
  listReminderCandidates,
  resolveNotificationEmail,
  runOutboxRelayPass,
  type CaseDueCandidate,
  type CaseDueKind,
  type ClaimedOutboxEvent,
  type GovernanceReminderCandidate,
  type GovernanceReminderKind,
  type ReminderCandidate,
  type ReminderKind,
  type ReminderWindows,
  type RelayOptions,
  type RelayResult,
} from './outbox-relay.js';
export {
  AuditMetadataError,
  assertSafeAuditMetadata,
  verifyPlatformAuditChain,
  writeAuditEvent,
  writePlatformAuditForTenantDecision,
  writePlatformAuditEvent,
  writeTenantAuditAsPlatform,
  type AuditEventInput,
  type AuditMetadata,
  type AuditMetadataValue,
} from './audit.js';

// Enums (runtime values) and type-only model/input types.
export * from './generated/prisma/enums.js';
export type { Prisma } from './generated/prisma/client.js';
