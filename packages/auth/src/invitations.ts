/**
 * Workspace invitations (M02 / M05). The raw token exists only in the invitation email: the
 * database holds its SHA-256 hash. The tenant of an invitation being accepted comes from the stored
 * invitation (found by token hash), never from the request.
 */
import { normaliseEmail, randomToken, sha256Hex } from '@dpdp/crypto';
import {
  MembershipRole,
  isUuid,
  withTenant,
  writeAuditEvent,
  type Prisma,
  type TenantContext,
  type TenantDb,
} from '@dpdp/database';
import { mintTenantContext, resolveInvitationTokenHash } from '@dpdp/database/internal';
import type { Schemas } from '@dpdp/shared-types';
import { z } from 'zod';
import type { AuthEnv } from './env.js';
import { HttpError, forbidden, notFound } from './errors.js';
import { toPage, type PageRequest } from './http.js';
import { logger } from './log.js';
import type { Mailer } from './mailer.js';
import { writeOutboxEvent } from './outbox.js';
import { MODULES } from './rbac.js';
import { countSeats, enforceUserLimit, lockSeats } from './subscription.js';
import type { SessionInfo } from './context.js';

export const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const SCOPE_TYPES = ['DEPARTMENT', 'MODULE', 'AUDIT', 'ASSESSMENT'] as const;
/** Roles whose access is never narrowed by scopes (see rbac.ts), so scopes would mislead. */
const UNSCOPED_ROLES: ReadonlySet<string> = new Set(['CLIENT_ADMIN', 'PRIVACY_OFFICER']);

export const inviteUserBody = z
  .object({
    email: z.email().max(254),
    role: z.enum(MembershipRole),
    scopes: z
      .array(
        z
          .object({ scope_type: z.enum(SCOPE_TYPES), scope_value: z.string().min(1).max(128) })
          .strict(),
      )
      .max(20)
      .optional(),
  })
  .strict();
export type InviteUserBody = z.infer<typeof inviteUserBody>;

export const acceptInvitationBody = z
  .object({ token: z.string().regex(/^[A-Za-z0-9_-]{20,128}$/) })
  .strict();

/** Stored shape of `invitations.scopes` (documented in the Prisma schema). */
const storedScopes = z.array(
  z.object({ scopeType: z.enum(SCOPE_TYPES), scopeValue: z.string().min(1).max(128) }),
);

function scopesForApi(raw: unknown): Schemas['InvitationScope'][] {
  return storedScopes
    .parse(raw)
    .map((s) => ({ scope_type: s.scopeType, scope_value: s.scopeValue }));
}

type InvitationRow = {
  id: string;
  email: string;
  role: Schemas['MembershipRole'];
  status: Schemas['InvitationStatus'];
  scopes: unknown;
  expiresAt: Date;
  createdAt: Date;
  invitedById: string;
  acceptedAt: Date | null;
};

const INVITATION_SELECT = {
  id: true,
  email: true,
  role: true,
  status: true,
  scopes: true,
  expiresAt: true,
  createdAt: true,
  invitedById: true,
  acceptedAt: true,
} as const;

function toApi(row: InvitationRow, now: Date): Schemas['Invitation'] {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    // A PENDING row past its expiry is reported EXPIRED; the stored status is not rewritten.
    status: row.status === 'PENDING' && row.expiresAt <= now ? 'EXPIRED' : row.status,
    scopes: scopesForApi(row.scopes),
    expires_at: row.expiresAt.toISOString(),
    created_at: row.createdAt.toISOString(),
    invited_by_id: row.invitedById,
    accepted_at: row.acceptedAt ? row.acceptedAt.toISOString() : null,
  };
}

// ---- Invite ---------------------------------------------------------------------------

async function validateScopes(
  db: TenantDb,
  tenantId: string,
  role: string,
  scopes: NonNullable<InviteUserBody['scopes']>,
): Promise<void> {
  if (scopes.length === 0) return;
  if (UNSCOPED_ROLES.has(role)) {
    throw new HttpError(
      422,
      'scopes_not_applicable',
      'Scopes cannot be set for this role: its access is not scope-limited',
    );
  }
  const invalid = () =>
    new HttpError(422, 'invalid_scope', 'A scope does not exist in this workspace');
  const idsOf = (type: (typeof SCOPE_TYPES)[number]) => [
    ...new Set(scopes.filter((s) => s.scope_type === type).map((s) => s.scope_value)),
  ];

  for (const value of idsOf('MODULE')) {
    if (!(MODULES as readonly string[]).includes(value)) throw invalid();
  }
  const checks: [(typeof SCOPE_TYPES)[number], (ids: string[]) => Promise<number>][] = [
    ['DEPARTMENT', (ids) => db.department.count({ where: { tenantId, id: { in: ids } } })],
    ['AUDIT', (ids) => db.audit.count({ where: { tenantId, id: { in: ids } } })],
    ['ASSESSMENT', (ids) => db.assessment.count({ where: { tenantId, id: { in: ids } } })],
  ];
  for (const [type, count] of checks) {
    const ids = idsOf(type);
    if (ids.length === 0) continue;
    if (!ids.every(isUuid) || (await count(ids)) !== ids.length) throw invalid();
  }
}

export interface InviteDeps {
  env: Pick<AuthEnv, 'APP_BASE_URL'>;
  mailer: Mailer;
}

export async function inviteUser(
  deps: InviteDeps,
  ctx: TenantContext,
  requestId: string,
  body: InviteUserBody,
): Promise<Schemas['Invitation']> {
  const invitedById = ctx.userId;
  if (!invitedById) throw forbidden('user_required', 'Only a signed-in user can invite');
  const email = normaliseEmail(body.email);
  const scopes = body.scopes ?? [];
  const token = randomToken(32);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + INVITATION_TTL_MS);

  const invitation = await withTenant(ctx, async (db) => {
    // Seats are counted and taken under one lock, so parallel invites cannot overshoot limit.users.
    await lockSeats(db, ctx.tenantId);
    await validateScopes(db, ctx.tenantId, body.role, scopes);

    // Inviting someone who already holds a seat is a mistake, not a resend. A REVOKED member can be
    // invited again (acceptance re-activates the membership).
    const holder = await db.membership.findFirst({
      where: { tenantId: ctx.tenantId, status: { in: ['ACTIVE', 'SUSPENDED'] }, user: { email } },
      select: { id: true },
    });
    if (holder) throw new HttpError(409, 'already_member', 'This person is already a member');

    // A new invitation for the same email replaces any pending one, so only one token is live.
    const pending = await db.invitation.findMany({
      where: { tenantId: ctx.tenantId, email, status: 'PENDING' },
      select: { id: true, role: true },
    });
    for (const old of pending) {
      const revoked = await db.invitation.updateMany({
        where: { id: old.id, tenantId: ctx.tenantId, status: 'PENDING' },
        data: { status: 'REVOKED' },
      });
      if (revoked.count !== 1) continue;
      await recordRevocation(db, ctx, old, 'REPLACED');
    }

    // After the replacement above, so re-inviting the same address does not count twice.
    await enforceUserLimit(db, ctx.tenantId, now, await countSeats(db, ctx.tenantId, now));

    const created = await db.invitation.create({
      data: {
        tenantId: ctx.tenantId,
        email,
        role: body.role,
        tokenHash: sha256Hex(token),
        status: 'PENDING',
        scopes: scopes.map((s) => ({
          scopeType: s.scope_type,
          scopeValue: s.scope_value,
        })) satisfies Prisma.InputJsonValue,
        expiresAt,
        invitedById,
      },
      select: INVITATION_SELECT,
    });
    await writeAuditEvent(db, ctx, {
      action: 'invitation.created',
      targetType: 'invitation',
      targetId: created.id,
      metadata: {
        role: created.role,
        scopeCount: scopes.length,
        expiresAt: expiresAt.toISOString(),
      },
    });
    await writeOutboxEvent(db, ctx, {
      type: 'invitation.created',
      aggregateType: 'invitation',
      aggregateId: created.id,
      data: { invitation_id: created.id, role: created.role, expires_at: expiresAt.toISOString() },
    });
    return created;
  });

  // After commit: never send mail from inside the transaction. The token is not stored anywhere
  // else, so a failed send leaves a pending invitation nobody can use (inviting again replaces it).
  const link = `${deps.env.APP_BASE_URL}/accept-invitation?token=${encodeURIComponent(token)}`;
  try {
    await deps.mailer.send({
      to: email,
      subject: 'You have been invited to a workspace on DPDP Platform',
      text:
        'You have been invited to join a workspace on DPDP Platform.\n\n' +
        `Accept the invitation (valid for 7 days): ${link}\n\n` +
        'Sign in, or create an account, with this email address first. ' +
        'If you were not expecting this invitation, ignore this email.',
    });
  } catch {
    // Log the request id only: the error text may contain the address.
    logger.error('invitation_email_failed', { request_id: requestId });
    throw new HttpError(
      503,
      'email_delivery_failed',
      'The invitation email could not be sent. Invite again to retry.',
    );
  }
  return toApi(invitation, now);
}

async function recordRevocation(
  db: TenantDb,
  ctx: TenantContext,
  invitation: { id: string; role: Schemas['MembershipRole'] },
  reason: 'REVOKED_BY_ADMIN' | 'REPLACED',
): Promise<void> {
  await writeAuditEvent(db, ctx, {
    action: 'invitation.revoked',
    targetType: 'invitation',
    targetId: invitation.id,
    metadata: { role: invitation.role, reason },
  });
  await writeOutboxEvent(db, ctx, {
    type: 'invitation.revoked',
    aggregateType: 'invitation',
    aggregateId: invitation.id,
    data: { invitation_id: invitation.id, role: invitation.role, reason },
  });
}

// ---- List and revoke -----------------------------------------------------------------

export async function listInvitations(
  ctx: TenantContext,
  page: PageRequest,
): Promise<Schemas['InvitationPage']> {
  const now = new Date();
  const rows = await withTenant(ctx, (db) =>
    db.invitation.findMany({
      where: { tenantId: ctx.tenantId, ...(page.cursor ? { id: { gt: page.cursor } } : {}) },
      select: INVITATION_SELECT,
      orderBy: { id: 'asc' },
      take: page.limit + 1,
    }),
  );
  const { data, next_cursor } = toPage(rows, page.limit, (r) => r.id);
  return { data: data.map((r) => toApi(r, now)), next_cursor };
}

export async function revokeInvitation(
  ctx: TenantContext,
  invitationId: string,
): Promise<Schemas['RevokeInvitationResponse']> {
  if (!isUuid(invitationId)) throw notFound();
  return withTenant(ctx, async (db) => {
    // RLS hides other tenants' rows; the explicit tenantId filter is defence in depth.
    const target = await db.invitation.findFirst({
      where: { id: invitationId, tenantId: ctx.tenantId },
      select: { id: true, role: true, status: true },
    });
    if (!target) throw notFound();
    if (target.status !== 'PENDING') {
      throw new HttpError(
        409,
        'invitation_not_pending',
        'Only a pending invitation can be revoked',
      );
    }
    const updated = await db.invitation.updateMany({
      where: { id: target.id, tenantId: ctx.tenantId, status: 'PENDING' },
      data: { status: 'REVOKED' },
    });
    if (updated.count !== 1) {
      throw new HttpError(
        409,
        'invitation_not_pending',
        'Only a pending invitation can be revoked',
      );
    }
    await recordRevocation(db, ctx, target, 'REVOKED_BY_ADMIN');
    return { invitation_id: target.id, status: 'REVOKED' };
  });
}

// ---- Accept ---------------------------------------------------------------------------

export async function acceptInvitation(
  session: SessionInfo,
  requestId: string,
  ipHash: string | null,
  userAgentHash: string | null,
  token: string,
): Promise<Schemas['AcceptInvitationResponse']> {
  if (!session.emailVerified) {
    throw forbidden(
      'email_not_verified',
      'Verify your email address before accepting an invitation',
    );
  }
  const resolved = await resolveInvitationTokenHash(sha256Hex(token));
  // Unknown token and a token for someone else's email are indistinguishable (404): holding a
  // leaked token must not reveal that the invitation exists or whom it was for.
  if (!resolved || normaliseEmail(resolved.email) !== normaliseEmail(session.email)) {
    throw notFound();
  }

  const ctx = mintTenantContext({
    tenantId: resolved.tenantId,
    userId: session.userId,
    actorType: 'USER',
    actorId: session.userId,
    source: 'session',
    requestId,
    ipHash,
    userAgentHash,
  });
  return withTenant(ctx, async (db) => {
    const now = new Date();
    await lockSeats(db, ctx.tenantId);
    const invitation = await db.invitation.findFirst({
      where: { id: resolved.invitationId, tenantId: ctx.tenantId },
      select: {
        id: true,
        role: true,
        status: true,
        scopes: true,
        expiresAt: true,
        invitedById: true,
      },
    });
    if (!invitation) throw notFound();
    if (invitation.status === 'ACCEPTED') {
      throw new HttpError(409, 'invitation_already_used', 'This invitation was already used');
    }
    if (invitation.status === 'REVOKED') {
      throw new HttpError(409, 'invitation_revoked', 'This invitation was revoked');
    }
    if (invitation.status === 'EXPIRED' || invitation.expiresAt <= now) {
      throw new HttpError(409, 'invitation_expired', 'This invitation has expired');
    }
    const tenant = await db.tenant.findUnique({
      where: { id: ctx.tenantId },
      select: { status: true },
    });
    if (!tenant || ['SUSPENDED', 'OFFBOARDING', 'CLOSED'].includes(tenant.status)) {
      throw new HttpError(
        409,
        'workspace_unavailable',
        'This workspace is not accepting new members',
      );
    }
    const scopes = storedScopes.parse(invitation.scopes);

    // Claim the invitation first. Two parallel accepts serialise on this row; the loser re-checks
    // the predicate, updates nothing and fails, so a token yields at most one membership.
    const claimed = await db.invitation.updateMany({
      where: {
        id: invitation.id,
        tenantId: ctx.tenantId,
        status: 'PENDING',
        expiresAt: { gt: now },
      },
      data: { status: 'ACCEPTED', acceptedAt: now, acceptedUserId: session.userId },
    });
    if (claimed.count !== 1) {
      throw new HttpError(409, 'invitation_already_used', 'This invitation was already used');
    }

    // The claimed invitation no longer counts as pending, so this counts every OTHER seat. The limit
    // may have dropped since the invitation was sent; a refusal rolls the claim back with the rest.
    const takeSeat = async () =>
      enforceUserLimit(db, ctx.tenantId, now, await countSeats(db, ctx.tenantId, now));

    const existing = await db.membership.findUnique({
      where: { tenantId_userId: { tenantId: ctx.tenantId, userId: session.userId } },
      select: { id: true, status: true },
    });
    let membershipId: string;
    let reactivated = false;
    if (!existing) {
      await takeSeat();
      membershipId = (
        await db.membership.create({
          data: {
            tenantId: ctx.tenantId,
            userId: session.userId,
            role: invitation.role,
            status: 'ACTIVE',
            invitedById: invitation.invitedById,
          },
          select: { id: true },
        })
      ).id;
    } else if (existing.status === 'REVOKED') {
      await takeSeat();
      // Re-invited after removal: restore the seat with the invited role and ONLY the invited
      // scopes (the old membership's scopes must not survive).
      await db.membershipScope.deleteMany({
        where: { tenantId: ctx.tenantId, membershipId: existing.id },
      });
      await db.membership.update({
        where: { id: existing.id },
        data: {
          status: 'ACTIVE',
          role: invitation.role,
          revokedAt: null,
          revokedById: null,
          invitedById: invitation.invitedById,
        },
      });
      membershipId = existing.id;
      reactivated = true;
    } else {
      throw new HttpError(409, 'already_member', 'You are already a member of this workspace');
    }

    if (scopes.length > 0) {
      await db.membershipScope.createMany({
        data: scopes.map((s) => ({
          tenantId: ctx.tenantId,
          membershipId,
          scopeType: s.scopeType,
          scopeValue: s.scopeValue,
          createdById: invitation.invitedById,
        })),
        skipDuplicates: true,
      });
    }

    await writeAuditEvent(db, ctx, {
      action: 'invitation.accepted',
      targetType: 'invitation',
      targetId: invitation.id,
      metadata: { role: invitation.role, membershipId, scopeCount: scopes.length },
    });
    await writeAuditEvent(db, ctx, {
      action: 'membership.created',
      targetType: 'membership',
      targetId: membershipId,
      metadata: { role: invitation.role, reactivated },
    });
    await writeOutboxEvent(db, ctx, {
      type: 'invitation.accepted',
      aggregateType: 'invitation',
      aggregateId: invitation.id,
      data: { invitation_id: invitation.id, membership_id: membershipId, role: invitation.role },
    });
    return { tenant_id: ctx.tenantId, membership_id: membershipId, role: invitation.role };
  });
}
