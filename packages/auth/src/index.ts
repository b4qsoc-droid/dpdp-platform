export { createAuth, type Auth } from './auth.js';
export type {
  ApiKeyRequestContext,
  AuthzContext,
  PlatformRequestContext,
  PublicRequestContext,
  RequestContext,
  SessionInfo,
  SessionRequestContext,
  PrivacyCentreRequestContext,
  SiteKeyRequestContext,
  TenantRequestContext,
} from './context.js';
export { seedDefaultControls, type SeedDefaultControls } from './default-controls.js';
export { loadAuthEnv, type AuthEnv } from './env.js';
export { HttpError, forbidden, notFound, unauthenticated } from './errors.js';
export {
  createRouter,
  defineRoute,
  parsePage,
  toPage,
  type HttpMethod,
  type JsonResult,
  type PageRequest,
  type Permission,
  type RouteDefinition,
  type Router,
} from './http.js';
export { SmtpMailer, type MailMessage, type Mailer } from './mailer.js';
export { RedisRateLimiter, type RateLimitResult, type RateLimitRule } from './rate-limit.js';
export {
  ACTIONS,
  MFA_REQUIRED_ROLES,
  MODULES,
  ROLE_GRANTS,
  can,
  canPlatform,
  type Action,
  type Decision,
  type ModuleKey,
  type PlatformAction,
  type Resource,
} from './rbac.js';
export {
  clientIp,
  resolveApiKeyContext,
  resolvePlatformContext,
  resolvePrivacyCentreContext,
  resolveSession,
  resolveSiteKeyContext,
  resolveTenantContext,
  type ResolverDeps,
} from './resolve.js';
export {
  writeOutboxEvent,
  writePlatformOutboxEvent,
  type OutboxEventInput,
  type PlatformOutboxType,
} from './outbox.js';
export { createComplianceRoutes, type ComplianceDeps } from './compliance-routes.js';
export { createDashboardRoute } from './dashboard-routes.js';
export { createReportRoutes, allowedReportKinds, type ReportRouteDeps } from './report-routes.js';
export { createRoutes, type RouteDeps } from './routes.js';
export { createAuthServer, type AuthServer, type AuthServerOptions } from './server.js';
export {
  CONFIGURATION_FAILURE,
  READINESS_CHECKS,
  checkReadiness,
  type ReadinessCheckName,
  type ReadinessProbes,
  type ReadinessReport,
} from './health.js';
