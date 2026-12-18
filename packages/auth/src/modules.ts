/** The product modules a plan can grant (feature key `module.<key>`). Shared by rbac.ts and entitlements.ts. */
export const MODULES = [
  'tenant_admin',
  'consent',
  'notices',
  'privacy_requests',
  'grievances',
  'ropa',
  'inventory',
  'retention',
  'vendors',
  'risk',
  'dpia',
  'incidents',
  'compliance',
  'evidence',
  'audits',
  'reports',
  'integrations',
] as const;
export type ModuleKey = (typeof MODULES)[number];
