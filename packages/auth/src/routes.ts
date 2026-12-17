/**
 * Implemented /api/v1 routes (docs/openapi.yaml, x-status: implemented). Response bodies are
 * typed against the generated contract (@dpdp/shared-types) and a contract test checks the
 * route table against the spec.
 */
import type { LookupHasher } from '@dpdp/crypto';
import { isUuid, withPlatform, withTenant, withUser, writeAuditEvent } from '@dpdp/database';
import { loadActiveMembership, mintTenantContext, mintUserContext } from '@dpdp/database/internal';
import type { Schemas } from '@dpdp/shared-types';
import { z } from 'zod';
import type { Auth } from './auth.js';
import type { SeedDefaultControls } from './default-controls.js';
import type { AuthEnv } from './env.js';
import { HttpError, forbidden, notFound } from './errors.js';
import { defineRoute, parsePage, toPage, type RouteDefinition } from './http.js';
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
      const body: Schemas['MeResponse'] = {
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
    handler: async ({ ctx, body }) => {
      const membership = await loadActiveMembership(ctx.session.userId, body.tenant_id);
      if (!membership) {
        throw forbidden('no_active_membership', 'You are not an active member of that workspace');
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

  const adminTenants = defineRoute({
    method: 'GET',
    path: '/api/v1/admin/tenants',
    auth: 'platform',
    platformPermission: 'tenants.read',
    handler: async ({ ctx, query }) => {
      const page = parsePage(query);
      const { rows, stats } = await withPlatform(ctx.platform, async (db) => {
        const rows = await db.tenant.findMany({
          where: page.cursor ? { id: { gt: page.cursor } } : {},
          select: { id: true, slug: true, name: true, status: true, createdAt: true },
          orderBy: { id: 'asc' },
          take: page.limit + 1,
        });
        // Counts only, via SECURITY DEFINER: the operator never reads tenant business rows.
        const stats = await db.$queryRaw<
          { tenant_id: string; active_members: bigint; applications: bigint }[]
        >`SELECT tenant_id, active_members, applications FROM app_platform_tenant_stats()`;
        return { rows, stats };
      });
      const byId = new Map(stats.map((s) => [s.tenant_id, s]));
      const { data, next_cursor } = toPage(rows, page.limit, (r) => r.id);
      const body: Schemas['PlatformTenantPage'] = {
        data: data.map((t) => ({
          id: t.id,
          slug: t.slug,
          name: t.name,
          status: t.status,
          created_at: iso(t.createdAt),
          active_members: Number(byId.get(t.id)?.active_members ?? 0),
          applications: Number(byId.get(t.id)?.applications ?? 0),
        })),
        next_cursor,
      };
      return { body };
    },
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
