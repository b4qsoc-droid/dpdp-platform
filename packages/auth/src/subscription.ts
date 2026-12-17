/**
 * Tenant-side subscription view (M03) and the `limit.users` seat check shared by invite and accept.
 */
import { loadTenantBilling, withTenant, type TenantDb } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import type { TenantRequestContext } from './context.js';
import { FEATURE_KEYS, limitOf } from './entitlements.js';
import { HttpError } from './errors.js';

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

/**
 * Seats in use: ACTIVE memberships plus PENDING invitations that have not expired. A pending
 * invitation already holds a seat, so an invitation cannot be sent to a tenant that is full.
 */
export async function countSeats(
  db: TenantDb,
  tenantId: string,
  now: Date,
  excludeInvitationId?: string,
): Promise<number> {
  const [active, pending] = await Promise.all([
    db.membership.count({ where: { tenantId, status: 'ACTIVE' } }),
    db.invitation.count({
      where: {
        tenantId,
        status: 'PENDING',
        expiresAt: { gt: now },
        ...(excludeInvitationId ? { id: { not: excludeInvitationId } } : {}),
      },
    }),
  ]);
  return active + pending;
}

/**
 * Serialises seat changes of one tenant for the rest of the transaction, so two parallel invites or
 * accepts cannot both take the last seat. Call it before counting.
 */
export async function lockSeats(db: TenantDb, tenantId: string): Promise<void> {
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`seats:${tenantId}`}, 0))`;
}

/**
 * Refuses (403 `limit_exceeded`) when one more seat would exceed `limit.users`. `seatsInUse` must
 * not include the seat being requested (for an accept, pass the count that excludes the
 * invitation being accepted).
 */
export async function enforceUserLimit(
  db: TenantDb,
  tenantId: string,
  now: Date,
  seatsInUse: number,
): Promise<void> {
  const billing = await loadTenantBilling(db, tenantId, now);
  const limit = limitOf({ billing }, 'limit.users');
  if (seatsInUse + 1 > limit) {
    throw new HttpError(
      403,
      'limit_exceeded',
      `Your plan allows ${limit} users (active members and pending invitations); the limit is reached`,
    );
  }
}

export async function getTenantSubscription(
  ctx: TenantRequestContext,
): Promise<Schemas['TenantSubscription']> {
  const { billing } = ctx;
  const now = new Date();
  const usage = await withTenant(ctx.db, async (db) => ({
    users: await countSeats(db, ctx.tenantId, now),
    applications: await db.application.count({ where: { tenantId: ctx.tenantId } }),
  }));
  const sub = billing.subscription;
  return {
    plan: sub ? { code: sub.planCode, name: sub.planName } : null,
    status: sub ? sub.status : 'NONE',
    writable: billing.writable,
    starts_at: iso(sub?.startsAt ?? null),
    trial_ends_at: iso(sub?.trialEndsAt ?? null),
    current_period_end: iso(sub?.currentPeriodEnd ?? null),
    entitlements: FEATURE_KEYS.map((key) => {
      if (key === 'module.tenant_admin') {
        return { feature_key: key, enabled: true, limit: null, source: 'always' as const };
      }
      const value = billing.entitlements.get(key);
      if (!value?.enabled) {
        return {
          feature_key: key,
          enabled: false,
          limit: null,
          source: value ? value.source : ('none' as const),
        };
      }
      return {
        feature_key: key,
        enabled: true,
        limit: key.startsWith('limit.') ? (value.limit ?? 0) : null,
        source: value.source,
      };
    }),
    usage: [
      { metric: 'users', used: usage.users, limit: limitOf(ctx, 'limit.users') },
      {
        metric: 'applications',
        used: usage.applications,
        limit: limitOf(ctx, 'limit.applications'),
      },
    ],
  };
}
