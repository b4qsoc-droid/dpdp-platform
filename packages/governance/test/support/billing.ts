import { computeBilling, type TenantBilling } from '@dpdp/database';

/**
 * A writable (ACTIVE) subscription whose plan enables exactly `keys` (feature keys such as
 * `module.ropa`). Built with the real `computeBilling`, so the shape cannot drift from D1's.
 * Synthetic data only.
 */
export function billingWith(keys: readonly string[]): TenantBilling {
  return computeBilling(
    {
      subscription: {
        id: '00000000-0000-4000-8000-000000000001',
        status: 'ACTIVE',
        startsAt: new Date('2026-01-01T00:00:00Z'),
        trialEndsAt: null,
        currentPeriodEnd: null,
        plan: {
          code: 'TEST',
          name: 'Test plan',
          isActive: true,
          entitlements: keys.map((featureKey) => ({
            featureKey,
            enabled: true,
            limitValue: null,
          })),
        },
      },
      overrides: [],
    },
    new Date(),
  );
}
