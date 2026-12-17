/** Builds a TenantBilling for unit tests of can() and the entitlement helpers. */
import { randomUUID } from 'node:crypto';
import { computeBilling, type RawBilling, type TenantBilling } from '@dpdp/database';

type SubStatus = 'TRIALING' | 'ACTIVE' | 'EXPIRED' | 'SUSPENDED' | 'CANCELLED';

export function testBilling(
  keys: readonly string[],
  opts: {
    status?: SubStatus;
    limits?: Record<string, number>;
    trialEndsAt?: Date | null;
    currentPeriodEnd?: Date | null;
    overrides?: RawBilling['overrides'];
    noSubscription?: boolean;
    now?: Date;
  } = {},
): TenantBilling {
  const now = opts.now ?? new Date();
  const status = opts.status ?? 'ACTIVE';
  const subscription: RawBilling['subscription'] = opts.noSubscription
    ? null
    : {
        id: randomUUID(),
        status,
        startsAt: new Date(now.getTime() - 86_400_000),
        trialEndsAt:
          opts.trialEndsAt !== undefined
            ? opts.trialEndsAt
            : status === 'TRIALING'
              ? new Date(now.getTime() + 86_400_000)
              : null,
        currentPeriodEnd: opts.currentPeriodEnd ?? null,
        plan: {
          code: 'TEST',
          name: 'Test plan',
          isActive: true,
          entitlements: [
            ...keys.map((featureKey) => ({ featureKey, enabled: true, limitValue: null })),
            ...Object.entries(opts.limits ?? {}).map(([featureKey, limitValue]) => ({
              featureKey,
              enabled: true,
              limitValue,
            })),
          ],
        },
      };
  return computeBilling({ subscription, overrides: opts.overrides ?? [] }, now);
}
