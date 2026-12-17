/**
 * Entitlement checks (M03). The effective value of a feature key is computed in
 * @dpdp/database (active override, else the current subscription's plan entitlement, else denied);
 * this file is the policy on top: which keys exist and what "denied" means for a request.
 *
 * Feature keys: `module.<ModuleKey>` for every module in rbac.ts, plus `limit.users` and
 * `limit.applications`. `module.tenant_admin` is always granted (a tenant must always be able to
 * manage itself); it is accepted as a key so the table is uniform, but never needs a plan row.
 */
import type { EntitlementValue, TenantBilling } from '@dpdp/database';
import { HttpError } from './errors.js';
import { MODULES, type ModuleKey } from './modules.js';

export const LIMIT_KEYS = ['limit.users', 'limit.applications'] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];
export type FeatureKey = `module.${ModuleKey}` | LimitKey;

export const FEATURE_KEYS: readonly FeatureKey[] = [
  ...MODULES.map((m) => `module.${m}` as const),
  ...LIMIT_KEYS,
];

const FEATURE_KEY_SET: ReadonlySet<string> = new Set(FEATURE_KEYS);
export const isFeatureKey = (key: string): key is FeatureKey => FEATURE_KEY_SET.has(key);
export const isLimitKey = (key: string): key is LimitKey =>
  (LIMIT_KEYS as readonly string[]).includes(key);

/** Anything that carries the request's billing state (tenant, API-key and site-key contexts). */
export interface EntitlementSubject {
  readonly billing: TenantBilling;
}

const ALWAYS: EntitlementValue = { enabled: true, limit: null, source: 'plan' };

/** The effective value, or null when the key is denied (absent or disabled). Deny by default. */
export function effectiveEntitlement(
  subject: EntitlementSubject,
  key: FeatureKey,
): EntitlementValue | null {
  if (key === 'module.tenant_admin') return ALWAYS;
  if (!isFeatureKey(key)) return null;
  const value = subject.billing.entitlements.get(key);
  return value?.enabled ? value : null;
}

export const isEntitled = (subject: EntitlementSubject, key: FeatureKey): boolean =>
  effectiveEntitlement(subject, key) !== null;

/** Throws 403 `entitlement_required` unless the feature is granted. Returns the effective value. */
export function requireEntitlement(subject: EntitlementSubject, key: FeatureKey): EntitlementValue {
  const value = effectiveEntitlement(subject, key);
  if (!value) {
    throw new HttpError(403, 'entitlement_required', `Your plan does not include ${key}`);
  }
  return value;
}

/**
 * The numeric cap of a `limit.*` key. A missing, disabled or null limit is 0: deny by default
 * (a limit that was never set is not "unlimited").
 */
export function limitOf(subject: EntitlementSubject, key: LimitKey): number {
  return effectiveEntitlement(subject, key)?.limit ?? 0;
}
