import type { ModuleKey } from '@dpdp/auth';
import type { Schemas } from '@dpdp/shared-types';

/** Message keys (messages/en.json) for the Plan page. Presentation only: the API value stays the truth. */
export const PLAN_MODULE_LABEL_KEY: Record<ModuleKey, string> = {
  tenant_admin: 'plan.module.tenant_admin',
  consent: 'plan.module.consent',
  notices: 'plan.module.notices',
  privacy_requests: 'plan.module.privacy_requests',
  grievances: 'plan.module.grievances',
  ropa: 'plan.module.ropa',
  inventory: 'plan.module.inventory',
  retention: 'plan.module.retention',
  vendors: 'plan.module.vendors',
  risk: 'plan.module.risk',
  dpia: 'plan.module.dpia',
  incidents: 'plan.module.incidents',
  compliance: 'plan.module.compliance',
  evidence: 'plan.module.evidence',
  audits: 'plan.module.audits',
  reports: 'plan.module.reports',
  integrations: 'plan.module.integrations',
};

export const ENTITLEMENT_SOURCE_LABEL_KEY: Record<
  Schemas['EffectiveEntitlement']['source'],
  string
> = {
  override: 'plan.source.override',
  plan: 'plan.source.plan',
  always: 'plan.source.always',
  none: 'plan.source.none',
};

/**
 * Modules a plan can grant that have no screen in the product yet. The Plan page shows them as
 * "Not available yet" instead of "Included: Yes", so an unbuilt feature never looks as if it worked.
 * Risk and DPIA have API routes but no screens; integrations has neither. Remove a module from this
 * set in the change that ships its screens.
 */
export const MODULES_WITHOUT_SCREENS: ReadonlySet<ModuleKey> = new Set([
  'risk',
  'dpia',
  'integrations',
]);

/** `module.risk` -> `risk`, or null for a key this page does not list as a module. */
export function moduleOf(featureKey: string): ModuleKey | null {
  if (!featureKey.startsWith('module.')) return null;
  const key = featureKey.slice('module.'.length);
  return key in PLAN_MODULE_LABEL_KEY ? (key as ModuleKey) : null;
}
