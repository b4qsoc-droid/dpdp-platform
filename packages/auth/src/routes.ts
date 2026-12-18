/**
 * Implemented /api/v1 routes (docs/openapi.yaml, x-status: implemented). Response bodies are
 * typed against the generated contract (@dpdp/shared-types) and a contract test checks the
 * route table against the spec.
 */
import type { LookupHasher } from '@dpdp/crypto';
import { isUuid, withTenant, withUser, writeAuditEvent } from '@dpdp/database';
import {
  findActivePlatformStaff,
  loadActiveMembership,
  mintTenantContext,
  mintUserContext,
} from '@dpdp/database/internal';
import type { Schemas } from '@dpdp/shared-types';
import { z } from 'zod';
import type { Auth } from './auth.js';
import type { SeedDefaultControls } from './default-controls.js';
import type { AuthEnv } from './env.js';
import { HttpError, forbidden, notFound } from './errors.js';
import {
  getPlatformTenant,
  listPlatformPlans,
  listPlatformTenants,
  reactivateTenant,
  removeEntitlementOverride,
  removeOverrideBody,
  setEntitlementOverride,
  setOverrideBody,
  setSubscriptionBody,
  setTenantSubscription,
  suspendTenant,
  suspendTenantBody,
  tenantStatusFilter,
  verifyPlatformLedger,
} from './platform-admin.js';
import { defineRoute, parsePage, toPage, type RouteDefinition } from './http.js';
import {
  listNotifications,
  markNotificationRead,
  parseNotificationQuery,
} from './notifications.js';
import {
  acceptInvitation,
  acceptInvitationBody,
  inviteUser,
  inviteUserBody,
  listInvitations,
  revokeInvitation,
} from './invitations.js';
import type { Mailer } from './mailer.js';
import { createTenantBody, provisionTenant } from './onboarding.js';
import { requestHashes } from './resolve.js';
import { getTenantSubscription } from './subscription.js';
import {
  approveSupportAccess,
  approveSupportAccessBody,
  denySupportAccess,
  enterSupportTenant,
  listSupportAccess,
  requestSupportAccess,
  requestSupportAccessBody,
  revokeSupportAccess,
} from './support-access.js';
import type { RedisRateLimiter } from './rate-limit.js';
import { acceptTerms, getAgreementDocument, getCurrentTerms } from './terms.js';

const iso = (d: Date) => d.toISOString();

/** Server-side collaborators the routes need beyond the auth instance. */
export interface RouteDeps {
  env: Pick<AuthEnv, 'APP_BASE_URL'>;
  mailer: Mailer;
  hasher: LookupHasher;
  limiter: Pick<RedisRateLimiter, 'consume'>;
  /** Runs inside the workspace-provisioning transaction (see default-controls.ts). */
  seedDefaultControls: SeedDefaultControls;
}

export function createRoutes(auth: Auth, deps: RouteDeps): RouteDefinition[] {
  const me = defineRoute({
    method: 'GET',
    path: '/api/v1/me',
    auth: 'session',
    handler: async ({ ctx }) => {
      const { session } = ctx;
      const data = await withUser(mintUserContext(session.userId), async (db) => ({
        user: await db.user.findUnique({
          where: { id: session.userId },
          select: { id: true, name: true, email: true },
        }),
        memberships: await db.membership.findMany({
          where: { userId: session.userId, status: 'ACTIVE' },
          select: {
            id: true,
            role: true,
            tenant: { select: { id: true, name: true, status: true } },
          },
          orderBy: { id: 'asc' },
        }),
      }));
      if (!data.user) throw notFound();
      const staff = await findActivePlatformStaff(session.userId);
      const body: Schemas['MeResponse'] = {
        platform_role: staff?.role ?? null,
        user: data.user,
        session: {
          email_verified: session.emailVerified,
          two_factor_enabled: session.twoFactorEnabled,
          mfa_verified: session.mfa,
          active_tenant_id: session.activeTenantId,
          expires_at: iso(session.expiresAt),
        },
        memberships: data.memberships.map((m) => ({
          membership_id: m.id,
          role: m.role,
          tenant_id: m.tenant.id,
          tenant_name: m.tenant.name,
          tenant_status: m.tenant.status,
        })),
      };
      return { body };
    },
  });

  /**
   * Selects the workspace for this session. The requested tenant id is only a choice: it is
   * accepted only with an ACTIVE membership, and every later request re-checks that membership.
   */
  const selectTenant = defineRoute({
    method: 'PUT',
    path: '/api/v1/session/tenant',
    auth: 'session',
    body: z.object({ tenant_id: z.uuid() }).strict(),
    handler: async ({ ctx, body, request }) => {
      const membership = await loadActiveMembership(ctx.session.userId, body.tenant_id);
      if (!membership) {
        // No membership: only platform staff with an approved, live support grant may continue
        // (403 for anyone else, 404 for staff without a grant). Audited in both ledgers first.
        const response = await enterSupportTenant(
          deps,
          ctx.session,
          body.tenant_id,
          request,
          ctx.requestId,
        );
        const authCtx = await auth.$context;
        await authCtx.internalAdapter.updateSession(ctx.session.sessionToken, {
          activeTenantId: body.tenant_id,
        });
        return { body: response };
      }
      if (membership.tenantStatus === 'CLOSED')
        throw forbidden('tenant_closed', 'This workspace is closed');
      const authCtx = await auth.$context;
      await authCtx.internalAdapter.updateSession(ctx.session.sessionToken, {
        activeTenantId: membership.tenantId,
      });
      const tenantCtx = mintTenantContext({
        tenantId: membership.tenantId,
        userId: ctx.session.userId,
        actorType: 'USER',
        actorId: ctx.session.userId,
        source: 'session',
        requestId: ctx.requestId,
        ipHash: null,
        userAgentHash: null,
      });
      await withTenant(tenantCtx, (db) =>
        writeAuditEvent(db, tenantCtx, {
          action: 'session.tenant_selected',
          targetType: 'membership',
          targetId: membership.membershipId,
        }),
      );
      const response: Schemas['SelectTenantResponse'] = {
        active_tenant_id: membership.tenantId,
        role: membership.role,
        tenant_status: membership.tenantStatus,
      };
      return { body: response };
    },
  });

  const listMembers = defineRoute({
    method: 'GET',
    path: '/api/v1/tenant/members',
    auth: 'tenant',
    permission: { action: 'read', module: 'tenant_admin' },
    handler: async ({ ctx, query }) => {
      const page = parsePage(query);
      const rows = await withTenant(ctx.db, (db) =>
        db.membership.findMany({
          where: { tenantId: ctx.tenantId, ...(page.cursor ? { id: { gt: page.cursor } } : {}) },
          select: {
            id: true,
            role: true,
            status: true,
            createdAt: true,
            revokedAt: true,
            user: { select: { id: true, name: true, email: true } },
          },
          orderBy: { id: 'asc' },
          take: page.limit + 1,
        }),
      );
      const { data, next_cursor } = toPage(rows, page.limit, (r) => r.id);
      const body: Schemas['MemberPage'] = {
        data: data.map((m) => ({
          membership_id: m.id,
          role: m.role,
          status: m.status,
          created_at: iso(m.createdAt),
          revoked_at: m.revokedAt ? iso(m.revokedAt) : null,
          user: m.user,
        })),
        next_cursor,
      };
      return { body };
    },
  });

  const revokeMember = defineRoute({
    method: 'POST',
    path: '/api/v1/tenant/members/:membershipId/revoke',
    auth: 'tenant',
    permission: { action: 'manage', module: 'tenant_admin' },
    handler: async ({ ctx, params }) => {
      const membershipId = params.membershipId;
      if (!isUuid(membershipId)) throw notFound();
      const result = await withTenant(ctx.db, async (db) => {
        // RLS hides other tenants' rows; the explicit tenantId filter is defence in depth.
        const target = await db.membership.findFirst({
          where: { id: membershipId, tenantId: ctx.tenantId },
          select: { id: true, userId: true, role: true, status: true },
        });
        if (!target) throw notFound();
        if (target.userId === ctx.userId) {
          throw new HttpError(409, 'cannot_revoke_self', 'You cannot revoke your own membership');
        }
        if (target.status === 'REVOKED') {
          throw new HttpError(409, 'already_revoked', 'Membership is already revoked');
        }
        if (target.role === 'CLIENT_ADMIN') {
          const admins = await db.membership.count({
            where: { tenantId: ctx.tenantId, role: 'CLIENT_ADMIN', status: 'ACTIVE' },
          });
          if (admins <= 1) {
            throw new HttpError(
              409,
              'last_admin',
              'A workspace needs at least one active client admin',
            );
          }
        }
        const updated = await db.membership.updateMany({
          where: { id: target.id, tenantId: ctx.tenantId, status: { not: 'REVOKED' } },
          data: { status: 'REVOKED', revokedAt: new Date(), revokedById: ctx.userId },
        });
        if (updated.count !== 1) throw notFound();
        await writeAuditEvent(db, ctx.db, {
          action: 'membership.revoked',
          targetType: 'membership',
          targetId: target.id,
          metadata: { role: target.role, previousStatus: target.status },
        });
        const response: Schemas['RevokeMembershipResponse'] = {
          membership_id: target.id,
          status: 'REVOKED',
        };
        return response;
      });
      return { body: result };
    },
  });

  // ---- M01 Super Admin (platform console). Every route writes a PlatformAuditEvent. ----------

  const adminTenants = defineRoute({
    method: 'GET',
    path: '/api/v1/admin/tenants',
    auth: 'platform',
    platformPermission: 'tenants.read',
    handler: async ({ ctx, query }) => {
      const rawStatus = query.get('status');
      const status = rawStatus === null ? null : tenantStatusFilter.safeParse(rawStatus);
      if (status && !status.success) {
        throw new HttpError(400, 'invalid_query', 'status is not a tenant status');
      }
      return {
        body: await listPlatformTenants(ctx, parsePage(query), status ? status.data : null),
      };
    },
  });

  const adminPlans = defineRoute({
    method: 'GET',
    path: '/api/v1/admin/plans',
    auth: 'platform',
    platformPermission: 'tenants.read',
    handler: async ({ ctx }) => ({ body: await listPlatformPlans(ctx) }),
  });

  const adminTenant = defineRoute({
    method: 'GET',
    path: '/api/v1/admin/tenants/:id',
    auth: 'platform',
    platformPermission: 'tenants.read',
    handler: async ({ ctx, params }) => ({ body: await getPlatformTenant(ctx, params.id) }),
  });

  const adminSuspend = defineRoute({
    method: 'POST',
    path: '/api/v1/admin/tenants/:id/suspend',
    auth: 'platform',
    platformPermission: 'tenants.manage',
    body: suspendTenantBody,
    handler: async ({ ctx, params, body }) => ({
      body: await suspendTenant(ctx, params.id, body),
    }),
  });

  const adminReactivate = defineRoute({
    method: 'POST',
    path: '/api/v1/admin/tenants/:id/reactivate',
    auth: 'platform',
    platformPermission: 'tenants.manage',
    handler: async ({ ctx, params }) => ({ body: await reactivateTenant(ctx, params.id) }),
  });

  const adminSubscription = defineRoute({
    method: 'PUT',
    path: '/api/v1/admin/tenants/:id/subscription',
    auth: 'platform',
    platformPermission: 'plans.manage',
    body: setSubscriptionBody,
    handler: async ({ ctx, params, body }) => ({
      body: await setTenantSubscription(ctx, params.id, body),
    }),
  });

  const adminSetOverride = defineRoute({
    method: 'POST',
    path: '/api/v1/admin/tenants/:id/entitlement-overrides',
    auth: 'platform',
    platformPermission: 'plans.manage',
    body: setOverrideBody,
    handler: async ({ ctx, params, body }) => {
      const { created, override } = await setEntitlementOverride(ctx, params.id, body);
      return { status: created ? 201 : 200, body: override };
    },
  });

  const adminRemoveOverride = defineRoute({
    method: 'DELETE',
    path: '/api/v1/admin/tenants/:id/entitlement-overrides/:featureKey',
    auth: 'platform',
    platformPermission: 'plans.manage',
    body: removeOverrideBody,
    handler: async ({ ctx, params, body }) => ({
      body: await removeEntitlementOverride(ctx, params.id, params.featureKey, body),
    }),
  });

  const adminRequestSupport = defineRoute({
    method: 'POST',
    path: '/api/v1/admin/tenants/:id/support-access',
    auth: 'platform',
    platformPermission: 'support.request',
    body: requestSupportAccessBody,
    handler: async ({ ctx, params, body }) => ({
      status: 201,
      body: await requestSupportAccess(ctx, params.id, body),
    }),
  });

  const adminVerifyAudit = defineRoute({
    method: 'GET',
    path: '/api/v1/admin/audit/verify',
    auth: 'platform',
    platformPermission: 'audit.verify',
    handler: async ({ ctx }) => ({ body: await verifyPlatformLedger(ctx) }),
  });

  // ---- M03 subscription view and M01 support access (tenant side) -------------------------

  const tenantSubscription = defineRoute({
    method: 'GET',
    path: '/api/v1/tenant/subscription',
    auth: 'tenant',
    permission: { action: 'read', module: 'tenant_admin' },
    handler: async ({ ctx }) => ({ body: await getTenantSubscription(ctx) }),
  });

  // The member's own notifications: any ACTIVE member, whatever their role (permission.ownData).
  const notificationsList = defineRoute({
    method: 'GET',
    path: '/api/v1/tenant/notifications',
    auth: 'tenant',
    permission: { action: 'read', module: 'tenant_admin', ownData: true },
    handler: async ({ ctx, query }) => ({
      body: await listNotifications(ctx, parsePage(query), parseNotificationQuery(query)),
    }),
  });

  const notificationRead = defineRoute({
    method: 'POST',
    path: '/api/v1/tenant/notifications/:id/read',
    auth: 'tenant',
    permission: { action: 'update', module: 'tenant_admin', ownData: true },
    handler: async ({ ctx, params }) => ({ body: await markNotificationRead(ctx, params.id) }),
  });

  const supportAccessList = defineRoute({
    method: 'GET',
    path: '/api/v1/tenant/support-access',
    auth: 'tenant',
    permission: { action: 'read', module: 'tenant_admin' },
    handler: async ({ ctx, query }) => ({
      body: await listSupportAccess(ctx, parsePage(query)),
    }),
  });

  // 'manage' on tenant_admin belongs to CLIENT_ADMIN alone, and never to staff under a grant.
  const supportAccessApprove = defineRoute({
    method: 'POST',
    path: '/api/v1/tenant/support-access/:grantId/approve',
    auth: 'tenant',
    permission: { action: 'manage', module: 'tenant_admin' },
    body: approveSupportAccessBody,
    handler: async ({ ctx, params, body }) => ({
      body: await approveSupportAccess(ctx, params.grantId, body),
    }),
  });

  const supportAccessDeny = defineRoute({
    method: 'POST',
    path: '/api/v1/tenant/support-access/:grantId/deny',
    auth: 'tenant',
    permission: { action: 'manage', module: 'tenant_admin' },
    handler: async ({ ctx, params }) => ({ body: await denySupportAccess(ctx, params.grantId) }),
  });

  const supportAccessRevoke = defineRoute({
    method: 'POST',
    path: '/api/v1/tenant/support-access/:grantId/revoke',
    auth: 'tenant',
    permission: { action: 'manage', module: 'tenant_admin' },
    handler: async ({ ctx, params }) => ({ body: await revokeSupportAccess(ctx, params.grantId) }),
  });

  // ---- M02 client onboarding ------------------------------------------------------------

  const currentTerms = defineRoute({
    method: 'GET',
    path: '/api/v1/terms/current',
    auth: 'session',
    handler: async ({ ctx }) => ({ body: await getCurrentTerms(ctx.session.userId) }),
  });

  // Registered after /terms/current: the router takes the first route that matches.
  const agreementDocument = defineRoute({
    method: 'GET',
    path: '/api/v1/terms/:id',
    auth: 'session',
    handler: async ({ ctx, params }) => ({
      body: await getAgreementDocument(ctx.session.userId, params.id ?? ''),
    }),
  });

  const acceptTermsRoute = defineRoute({
    method: 'POST',
    path: '/api/v1/terms/accept',
    auth: 'session',
    body: z.object({ agreement_document_ids: z.array(z.uuid()).min(1).max(4) }).strict(),
    handler: async ({ ctx, body, request }) => {
      const hashes = requestHashes(request, deps.hasher);
      const result = await acceptTerms({
        userId: ctx.session.userId,
        agreementDocumentIds: body.agreement_document_ids,
        ...hashes,
      });
      return { body: result };
    },
  });

  const createTenant = defineRoute({
    method: 'POST',
    path: '/api/v1/tenants',
    auth: 'session',
    body: createTenantBody,
    handler: async ({ ctx, body, request }) => {
      const { created, response } = await provisionTenant(deps, {
        userId: ctx.session.userId,
        emailVerified: ctx.session.emailVerified,
        requestId: ctx.requestId,
        body,
        ...requestHashes(request, deps.hasher),
      });
      return { status: created ? 201 : 200, body: response };
    },
  });

  // CLIENT_ADMIN only: ROLE_GRANTS gives 'manage' on tenant_admin to no other role.
  const inviteUserRoute = defineRoute({
    method: 'POST',
    path: '/api/v1/users/invite',
    auth: 'tenant',
    permission: { action: 'manage', module: 'tenant_admin' },
    body: inviteUserBody,
    handler: async ({ ctx, body }) => ({
      status: 201,
      body: await inviteUser(deps, ctx.db, ctx.requestId, body),
    }),
  });

  const acceptInvitationRoute = defineRoute({
    method: 'POST',
    path: '/api/v1/invitations/accept',
    auth: 'session',
    body: acceptInvitationBody,
    handler: async ({ ctx, body, request }) => {
      const { ipHash, userAgentHash } = requestHashes(request, deps.hasher);
      return {
        body: await acceptInvitation(ctx.session, ctx.requestId, ipHash, userAgentHash, body.token),
      };
    },
  });

  const listInvitationsRoute = defineRoute({
    method: 'GET',
    path: '/api/v1/tenant/invitations',
    auth: 'tenant',
    permission: { action: 'read', module: 'tenant_admin' },
    handler: async ({ ctx, query }) => ({
      body: await listInvitations(ctx.db, parsePage(query)),
    }),
  });

  const revokeInvitationRoute = defineRoute({
    method: 'POST',
    path: '/api/v1/tenant/invitations/:invitationId/revoke',
    auth: 'tenant',
    permission: { action: 'manage', module: 'tenant_admin' },
    handler: async ({ ctx, params }) => ({
      body: await revokeInvitation(ctx.db, params.invitationId ?? ''),
    }),
  });

  return [
    me,
    selectTenant,
    listMembers,
    revokeMember,
    adminTenants,
    adminPlans,
    adminTenant,
    adminSuspend,
    adminReactivate,
    adminSubscription,
    adminSetOverride,
    adminRemoveOverride,
    adminRequestSupport,
    adminVerifyAudit,
    tenantSubscription,
    notificationsList,
    notificationRead,
    supportAccessList,
    supportAccessApprove,
    supportAccessDeny,
    supportAccessRevoke,
    currentTerms,
    agreementDocument,
    acceptTermsRoute,
    createTenant,
    inviteUserRoute,
    acceptInvitationRoute,
    listInvitationsRoute,
    revokeInvitationRoute,
  ];
}
