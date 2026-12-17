/**
 * Step 6 routes: identity, tenant selection, membership administration, operator tenant list.
 * Each is a real database-backed implementation; nothing here is a stub.
 */
import { isUuid, withPlatform, withTenant, withUser, writeAuditEvent } from '@dpdp/database';
import { loadActiveMembership, mintTenantContext, mintUserContext } from '@dpdp/database/internal';
import { z } from 'zod';
import type { Auth } from './auth.js';
import { HttpError, forbidden, notFound } from './errors.js';
import { defineRoute, type RouteDefinition } from './http.js';

export function createRoutes(auth: Auth): RouteDefinition[] {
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
          orderBy: { createdAt: 'asc' },
        }),
      }));
      return {
        body: {
          user: data.user,
          session: {
            emailVerified: session.emailVerified,
            twoFactorEnabled: session.twoFactorEnabled,
            mfaVerified: session.mfa,
            activeTenantId: session.activeTenantId,
            expiresAt: session.expiresAt,
          },
          memberships: data.memberships.map((m) => ({
            membershipId: m.id,
            role: m.role,
            tenantId: m.tenant.id,
            tenantName: m.tenant.name,
            tenantStatus: m.tenant.status,
          })),
        },
      };
    },
  });

  /**
   * Selects the workspace for this session. The requested tenant id is only a choice: it is
   * accepted only if the user has an ACTIVE membership there, and every later request
   * re-checks that membership.
   */
  const selectTenant = defineRoute({
    method: 'PUT',
    path: '/api/v1/session/tenant',
    auth: 'session',
    body: z.object({ tenantId: z.uuid() }).strict(),
    handler: async ({ ctx, body }) => {
      const membership = await loadActiveMembership(ctx.session.userId, body.tenantId);
      if (!membership)
        throw forbidden('no_active_membership', 'You are not an active member of that workspace');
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
      return {
        body: {
          activeTenantId: membership.tenantId,
          role: membership.role,
          tenantStatus: membership.tenantStatus,
        },
      };
    },
  });

  const listMembers = defineRoute({
    method: 'GET',
    path: '/api/v1/tenant/members',
    auth: 'tenant',
    permission: { action: 'read', module: 'tenant_admin' },
    handler: async ({ ctx }) => {
      const members = await withTenant(ctx.db, (db) =>
        db.membership.findMany({
          where: { tenantId: ctx.tenantId },
          select: {
            id: true,
            role: true,
            status: true,
            createdAt: true,
            revokedAt: true,
            user: { select: { id: true, name: true, email: true } },
          },
          orderBy: { createdAt: 'asc' },
        }),
      );
      return { body: { members } };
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
        if (target.userId === ctx.userId)
          throw new HttpError(409, 'cannot_revoke_self', 'You cannot revoke your own membership');
        if (target.status === 'REVOKED')
          throw new HttpError(409, 'already_revoked', 'Membership is already revoked');
        if (target.role === 'CLIENT_ADMIN') {
          const admins = await db.membership.count({
            where: { tenantId: ctx.tenantId, role: 'CLIENT_ADMIN', status: 'ACTIVE' },
          });
          if (admins <= 1)
            throw new HttpError(
              409,
              'last_admin',
              'A workspace needs at least one active client admin',
            );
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
        return { membershipId: target.id, status: 'REVOKED' as const };
      });
      return { body: result };
    },
  });

  const adminTenants = defineRoute({
    method: 'GET',
    path: '/api/v1/admin/tenants',
    auth: 'platform',
    platformPermission: 'tenants.read',
    handler: async ({ ctx }) => {
      const tenants = await withPlatform(ctx.platform, async (db) => {
        const rows = await db.tenant.findMany({
          select: { id: true, slug: true, name: true, status: true, createdAt: true },
          orderBy: { createdAt: 'asc' },
        });
        // Counts only, via SECURITY DEFINER: the operator never reads tenant business rows.
        const stats = await db.$queryRaw<
          { tenant_id: string; active_members: bigint; applications: bigint }[]
        >`
          SELECT tenant_id, active_members, applications FROM app_platform_tenant_stats()`;
        const byId = new Map(stats.map((s) => [s.tenant_id, s]));
        return rows.map((t) => ({
          ...t,
          activeMembers: Number(byId.get(t.id)?.active_members ?? 0),
          applications: Number(byId.get(t.id)?.applications ?? 0),
        }));
      });
      return { body: { tenants } };
    },
  });

  return [me, selectTenant, listMembers, revokeMember, adminTenants];
}
