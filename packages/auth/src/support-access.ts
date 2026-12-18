/**
 * Support access (M01): platform staff reach a tenant's workspace ONLY through a time-bound grant
 * that the tenant's own client admin approved.
 *
 *   staff request  -> REQUESTED   (platform route; one open request per staff member and tenant)
 *   client admin   -> APPROVED (window starts now, lasts the requested duration, read-only unless
 *                     allow_write) | DENIED
 *   client admin   -> REVOKED     (any time while APPROVED)
 *   clock          -> EXPIRED     (evaluated at read time; nothing rewrites the row)
 *
 * Every step is written to BOTH ledgers: the platform ledger (PlatformAuditEvent) and the tenant's
 * own audit ledger, so the tenant sees who asked for what and what they did. The database enforces
 * the state machine (migration 0007): staff cannot approve, the window cannot outlast the request.
 */
import {
  isUuid,
  withPlatform,
  withTenant,
  writeAuditEvent,
  writePlatformAuditEvent,
  writePlatformAuditForTenantDecision,
  writeTenantAuditAsPlatform,
  type AuditMetadata,
  type PlatformDb,
} from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import { z } from 'zod';
import type { PlatformRequestContext, SessionInfo, TenantRequestContext } from './context.js';
import { HttpError, forbidden, notFound } from './errors.js';
import { toPage, type PageRequest } from './http.js';
import { writeOutboxEvent, writePlatformOutboxEvent } from './outbox.js';
import { buildSupportContext, type ResolverDeps } from './resolve.js';

const MINUTE_MS = 60 * 1000;
/** A request nobody decided within this time lapses (reported EXPIRED; the stored row is not rewritten). */
export const REQUEST_TTL_MS = 24 * 60 * MINUTE_MS;

/** The oldest `requested_at` that still counts as a live request at `now`. */
const requestCutoff = (now: Date): Date => new Date(now.getTime() - REQUEST_TTL_MS);
const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

type GrantRow = {
  id: string;
  staffUserId: string;
  reason: string;
  status: Schemas['SupportAccessStatus'];
  allowWrite: boolean;
  requestedDurationMinutes: number;
  requestedAt: Date;
  decidedAt: Date | null;
  startsAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
};

const GRANT_SELECT = {
  id: true,
  staffUserId: true,
  reason: true,
  status: true,
  allowWrite: true,
  requestedDurationMinutes: true,
  requestedAt: true,
  decidedAt: true,
  startsAt: true,
  expiresAt: true,
  revokedAt: true,
} as const;

/**
 * Computed at read time, like subscription status; the stored row is not rewritten.
 * - APPROVED whose window has passed is EXPIRED.
 * - REQUESTED for 24 hours or more is EXPIRED (the request lapsed).
 */
export function effectiveGrantStatus(
  grant: {
    status: Schemas['SupportAccessStatus'];
    expiresAt: Date | null;
    requestedAt: Date;
  },
  now: Date,
): Schemas['SupportAccessStatus'] {
  if (grant.status === 'APPROVED' && grant.expiresAt && grant.expiresAt <= now) return 'EXPIRED';
  if (grant.status === 'REQUESTED' && grant.requestedAt <= requestCutoff(now)) return 'EXPIRED';
  return grant.status;
}

function toApi(row: GrantRow, now: Date): Schemas['SupportAccessGrant'] {
  return {
    id: row.id,
    staff_user_id: row.staffUserId,
    reason: row.reason,
    status: effectiveGrantStatus(row, now),
    allow_write: row.allowWrite,
    requested_duration_minutes: row.requestedDurationMinutes,
    requested_at: row.requestedAt.toISOString(),
    decided_at: iso(row.decidedAt),
    starts_at: iso(row.startsAt),
    expires_at: iso(row.expiresAt),
    revoked_at: iso(row.revokedAt),
  };
}

// ---- Staff: request --------------------------------------------------------------------------

export const requestSupportAccessBody = z
  .object({
    reason: z
      .string()
      .trim()
      .min(10)
      .max(500)
      .regex(/^[^\p{C}]+$/u, 'control characters are not allowed'),
    duration_minutes: z.number().int().min(1).max(480),
  })
  .strict();

export async function requestSupportAccess(
  ctx: PlatformRequestContext,
  id: string | undefined,
  body: z.infer<typeof requestSupportAccessBody>,
): Promise<Schemas['SupportAccessGrant']> {
  if (!id || !isUuid(id)) throw notFound();
  const tenantId = id.toLowerCase();
  const staffUserId = ctx.platform.userId;
  return withPlatform(ctx.platform, async (db: PlatformDb) => {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`support:${tenantId}:${staffUserId}`}, 0))`;
    const now = new Date();
    const tenant = await db.tenant.findUnique({
      where: { id: tenantId },
      select: { status: true },
    });
    if (!tenant) throw notFound();
    if (tenant.status === 'CLOSED') {
      throw new HttpError(409, 'tenant_closed', 'This tenant is closed');
    }
    const open = await db.supportAccessGrant.findFirst({
      where: {
        tenantId,
        staffUserId,
        OR: [
          { status: 'REQUESTED', requestedAt: { gt: requestCutoff(now) } },
          { status: 'APPROVED', revokedAt: null, expiresAt: { gt: now } },
        ],
      },
      select: { id: true },
    });
    if (open) {
      throw new HttpError(
        409,
        'support_access_open',
        'You already have an open request or a live grant for this tenant',
      );
    }
    const grant = await db.supportAccessGrant.create({
      data: {
        tenantId,
        staffUserId,
        reason: body.reason,
        requestedDurationMinutes: body.duration_minutes,
      },
      select: GRANT_SELECT,
    });
    await writePlatformAuditEvent(db, ctx.platform, {
      action: 'support_access.requested',
      targetType: 'support_access_grant',
      targetId: grant.id,
      tenantRef: tenantId,
      metadata: { durationMinutes: body.duration_minutes, reasonLength: body.reason.length },
    });
    await writeTenantAuditAsPlatform(db, ctx.platform, {
      action: 'support_access.requested',
      tenantId,
      grantId: grant.id,
      metadata: { durationMinutes: body.duration_minutes },
    });
    await writePlatformOutboxEvent(db, ctx.platform, tenantId, {
      type: 'support_access.requested',
      aggregateType: 'support_access_grant',
      aggregateId: grant.id,
      data: { grant_id: grant.id, requested_duration_minutes: body.duration_minutes },
    });
    return toApi(grant, now);
  });
}

// ---- Tenant admin: list, approve, deny, revoke -----------------------------------------------

export async function listSupportAccess(
  ctx: TenantRequestContext,
  page: PageRequest,
): Promise<Schemas['SupportAccessGrantPage']> {
  const now = new Date();
  const rows = await withTenant(ctx.db, (db) =>
    db.supportAccessGrant.findMany({
      where: { tenantId: ctx.tenantId, ...(page.cursor ? { id: { gt: page.cursor } } : {}) },
      select: GRANT_SELECT,
      orderBy: { id: 'asc' },
      take: page.limit + 1,
    }),
  );
  const { data, next_cursor } = toPage(rows, page.limit, (r) => r.id);
  return { data: data.map((r) => toApi(r, now)), next_cursor };
}

export const approveSupportAccessBody = z.object({ allow_write: z.boolean().optional() }).strict();

type Decision = 'approve' | 'deny';

async function decide(
  ctx: TenantRequestContext,
  grantId: string | undefined,
  decision: Decision,
  allowWrite: boolean,
): Promise<Schemas['SupportAccessGrant']> {
  if (!grantId || !isUuid(grantId)) throw notFound();
  return withTenant(ctx.db, async (db) => {
    const now = new Date();
    // RLS hides other tenants' rows; the explicit tenantId filter is defence in depth.
    const grant = await db.supportAccessGrant.findFirst({
      where: { id: grantId, tenantId: ctx.tenantId },
      select: GRANT_SELECT,
    });
    if (!grant) throw notFound();
    // Nobody approves their own request, even a staff member who is also a client admin here.
    if (decision === 'approve' && grant.staffUserId === ctx.userId) {
      throw forbidden('self_approval', 'You cannot approve your own support access request');
    }
    if (grant.status === 'REQUESTED' && effectiveGrantStatus(grant, now) === 'EXPIRED') {
      throw new HttpError(
        409,
        'request_lapsed',
        'This request was not decided within 24 hours and has lapsed; ask the staff member to request again',
      );
    }
    if (grant.status !== 'REQUESTED') {
      throw new HttpError(409, 'grant_not_pending', 'Only a requested grant can be decided');
    }
    const startsAt = now;
    const expiresAt = new Date(now.getTime() + grant.requestedDurationMinutes * MINUTE_MS);
    const claimed = await db.supportAccessGrant.updateMany({
      where: {
        id: grant.id,
        tenantId: ctx.tenantId,
        status: 'REQUESTED',
        requestedAt: { gt: requestCutoff(now) },
      },
      data:
        decision === 'approve'
          ? {
              status: 'APPROVED',
              decidedById: ctx.userId,
              decidedAt: now,
              startsAt,
              expiresAt,
              allowWrite,
            }
          : { status: 'DENIED', decidedById: ctx.userId, decidedAt: now },
    });
    if (claimed.count !== 1) {
      throw new HttpError(409, 'grant_not_pending', 'Only a requested grant can be decided');
    }
    const action = decision === 'approve' ? 'support_access.approved' : 'support_access.denied';
    const metadata: AuditMetadata =
      decision === 'approve'
        ? {
            durationMinutes: grant.requestedDurationMinutes,
            allowWrite,
            expiresAt: expiresAt.toISOString(),
          }
        : { durationMinutes: grant.requestedDurationMinutes };
    await writeAuditEvent(db, ctx.db, {
      action,
      targetType: 'support_access_grant',
      targetId: grant.id,
      metadata,
    });
    await writePlatformAuditForTenantDecision(ctx.db, { action, targetId: grant.id, metadata });
    if (decision === 'approve') {
      await writeOutboxEvent(db, ctx.db, {
        type: 'support_access.approved',
        aggregateType: 'support_access_grant',
        aggregateId: grant.id,
        data: { grant_id: grant.id, allow_write: allowWrite, expires_at: expiresAt.toISOString() },
      });
    } else {
      await writeOutboxEvent(db, ctx.db, {
        type: 'support_access.denied',
        aggregateType: 'support_access_grant',
        aggregateId: grant.id,
        data: { grant_id: grant.id },
      });
    }
    const updated = await db.supportAccessGrant.findFirstOrThrow({
      where: { id: grant.id, tenantId: ctx.tenantId },
      select: GRANT_SELECT,
    });
    return toApi(updated, now);
  });
}

export const approveSupportAccess = (
  ctx: TenantRequestContext,
  grantId: string | undefined,
  body: z.infer<typeof approveSupportAccessBody>,
) => decide(ctx, grantId, 'approve', body.allow_write ?? false);

export const denySupportAccess = (ctx: TenantRequestContext, grantId: string | undefined) =>
  decide(ctx, grantId, 'deny', false);

export async function revokeSupportAccess(
  ctx: TenantRequestContext,
  grantId: string | undefined,
): Promise<Schemas['SupportAccessGrant']> {
  if (!grantId || !isUuid(grantId)) throw notFound();
  return withTenant(ctx.db, async (db) => {
    const now = new Date();
    const grant = await db.supportAccessGrant.findFirst({
      where: { id: grantId, tenantId: ctx.tenantId },
      select: GRANT_SELECT,
    });
    if (!grant) throw notFound();
    if (effectiveGrantStatus(grant, now) !== 'APPROVED' || grant.revokedAt) {
      throw new HttpError(409, 'grant_not_active', 'Only a live, approved grant can be revoked');
    }
    const claimed = await db.supportAccessGrant.updateMany({
      where: { id: grant.id, tenantId: ctx.tenantId, status: 'APPROVED', revokedAt: null },
      data: { status: 'REVOKED', revokedAt: now },
    });
    if (claimed.count !== 1) {
      throw new HttpError(409, 'grant_not_active', 'Only a live, approved grant can be revoked');
    }
    const metadata = { allowWrite: grant.allowWrite };
    await writeAuditEvent(db, ctx.db, {
      action: 'support_access.revoked',
      targetType: 'support_access_grant',
      targetId: grant.id,
      metadata,
    });
    await writePlatformAuditForTenantDecision(ctx.db, {
      action: 'support_access.revoked',
      targetId: grant.id,
      metadata,
    });
    await writeOutboxEvent(db, ctx.db, {
      type: 'support_access.revoked',
      aggregateType: 'support_access_grant',
      aggregateId: grant.id,
      data: { grant_id: grant.id },
    });
    const updated = await db.supportAccessGrant.findFirstOrThrow({
      where: { id: grant.id, tenantId: ctx.tenantId },
      select: GRANT_SELECT,
    });
    return toApi(updated, now);
  });
}

// ---- Staff: enter the tenant (PUT /session/tenant without a membership) -------------------------

/**
 * Validates the staff member's grant for `tenantId` and writes the "entered" step to both ledgers.
 * Throws 403 for a non-staff user, 404 for staff without a live grant. The caller then stores the
 * tenant in the session; every later request is re-checked against the grant (resolve.ts).
 */
export async function enterSupportTenant(
  deps: Pick<ResolverDeps, 'hasher'>,
  session: SessionInfo,
  tenantId: string,
  request: Request,
  requestId: string,
): Promise<Schemas['SelectTenantResponse']> {
  const ctx = await buildSupportContext(deps, session, tenantId, request, requestId);
  const support = ctx.support!;
  if (!ctx.mfa) {
    throw forbidden('mfa_required', 'Platform staff need an MFA-verified session');
  }
  if (ctx.tenantStatus === 'CLOSED') throw forbidden('tenant_closed', 'This workspace is closed');
  const metadata = { allowWrite: support.allowWrite };
  await withTenant(ctx.db, (db) =>
    writeAuditEvent(db, ctx.db, {
      action: 'support_access.entered',
      targetType: 'support_access_grant',
      targetId: support.grantId,
      metadata,
    }),
  );
  await withPlatform(support.platform, (db) =>
    writePlatformAuditEvent(db, support.platform, {
      action: 'support_access.entered',
      targetType: 'support_access_grant',
      targetId: support.grantId,
      tenantRef: ctx.tenantId,
      metadata,
    }),
  );
  return { active_tenant_id: ctx.tenantId, role: null, tenant_status: ctx.tenantStatus };
}
