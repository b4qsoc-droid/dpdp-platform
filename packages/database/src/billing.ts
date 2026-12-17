/**
 * Effective subscription and entitlements of one tenant (M03).
 *
 *   effective value of a feature key = active EntitlementOverride (not expired)
 *                                      else the current subscription's PlanEntitlement
 *                                      else denied.
 *
 * The current subscription is the newest non-CANCELLED one that has started. Its status is
 * evaluated at READ time: a TRIALING subscription past trial_ends_at, or a TRIALING/ACTIVE one past
 * current_period_end, is EXPIRED (nothing rewrites the stored row). An expired tenant keeps the
 * entitlements of its plan (read access) but is not `writable`.
 *
 * This file is pure computation plus one read; the policy (what an expired tenant may do) lives in
 * packages/auth (rbac.ts).
 */
import type { SubscriptionStatus } from './generated/prisma/enums.js';
import type { TenantDb } from './scoped.js';

export interface EntitlementValue {
  readonly enabled: boolean;
  /** Numeric cap for `limit.*` keys. Null for module keys. */
  readonly limit: number | null;
  readonly source: 'override' | 'plan';
}

export interface BillingSubscription {
  readonly id: string;
  readonly planCode: string;
  readonly planName: string;
  /** Effective status (see file comment). */
  readonly status: SubscriptionStatus;
  /** Status as stored. */
  readonly storedStatus: SubscriptionStatus;
  readonly startsAt: Date;
  readonly trialEndsAt: Date | null;
  readonly currentPeriodEnd: Date | null;
}

export interface TenantBilling {
  /** Null when the tenant has no current subscription: every entitlement then comes from overrides only. */
  readonly subscription: BillingSubscription | null;
  /** True only for an effective TRIALING or ACTIVE subscription. Creating or changing data needs it. */
  readonly writable: boolean;
  readonly entitlements: ReadonlyMap<string, EntitlementValue>;
}

export interface RawBilling {
  subscription: {
    id: string;
    status: SubscriptionStatus;
    startsAt: Date;
    trialEndsAt: Date | null;
    currentPeriodEnd: Date | null;
    plan: {
      code: string;
      name: string;
      isActive: boolean;
      entitlements: { featureKey: string; enabled: boolean; limitValue: number | null }[];
    };
  } | null;
  overrides: {
    featureKey: string;
    enabled: boolean;
    limitValue: number | null;
    expiresAt: Date | null;
  }[];
}

export function effectiveSubscriptionStatus(
  sub: {
    status: SubscriptionStatus;
    trialEndsAt: Date | null;
    currentPeriodEnd: Date | null;
  },
  now: Date,
): SubscriptionStatus {
  if (sub.status === 'TRIALING' || sub.status === 'ACTIVE') {
    if (sub.currentPeriodEnd && sub.currentPeriodEnd <= now) return 'EXPIRED';
  }
  // A trial without an end date is not a trial we can reason about: deny by default.
  if (sub.status === 'TRIALING' && (!sub.trialEndsAt || sub.trialEndsAt <= now)) return 'EXPIRED';
  return sub.status;
}

export function computeBilling(raw: RawBilling, now: Date): TenantBilling {
  const entitlements = new Map<string, EntitlementValue>();
  let subscription: BillingSubscription | null = null;
  if (raw.subscription) {
    const s = raw.subscription;
    subscription = {
      id: s.id,
      planCode: s.plan.code,
      planName: s.plan.name,
      status: effectiveSubscriptionStatus(s, now),
      storedStatus: s.status,
      startsAt: s.startsAt,
      trialEndsAt: s.trialEndsAt,
      currentPeriodEnd: s.currentPeriodEnd,
    };
    if (s.plan.isActive) {
      for (const e of s.plan.entitlements) {
        entitlements.set(e.featureKey, { enabled: e.enabled, limit: e.limitValue, source: 'plan' });
      }
    }
  }
  for (const o of raw.overrides) {
    if (o.expiresAt && o.expiresAt <= now) continue;
    entitlements.set(o.featureKey, { enabled: o.enabled, limit: o.limitValue, source: 'override' });
  }
  return {
    subscription,
    writable: subscription?.status === 'TRIALING' || subscription?.status === 'ACTIVE',
    entitlements,
  };
}

/** Reads the tenant's billing state inside a transaction that already carries the tenant context. */
export async function loadTenantBilling(
  db: Pick<TenantDb, 'subscription' | 'entitlementOverride'>,
  tenantId: string,
  now: Date = new Date(),
): Promise<TenantBilling> {
  const subscription = await db.subscription.findFirst({
    where: { tenantId, status: { not: 'CANCELLED' }, startsAt: { lte: now } },
    orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      status: true,
      startsAt: true,
      trialEndsAt: true,
      currentPeriodEnd: true,
      plan: {
        select: {
          code: true,
          name: true,
          isActive: true,
          entitlements: { select: { featureKey: true, enabled: true, limitValue: true } },
        },
      },
    },
  });
  const overrides = await db.entitlementOverride.findMany({
    where: { tenantId, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
    select: { featureKey: true, enabled: true, limitValue: true, expiresAt: true },
  });
  return computeBilling({ subscription, overrides }, now);
}

/** Enabled feature keys, e.g. for `module.*` checks. */
export function enabledKeys(billing: TenantBilling): string[] {
  return [...billing.entitlements]
    .filter(([, v]) => v.enabled)
    .map(([k]) => k)
    .sort();
}
