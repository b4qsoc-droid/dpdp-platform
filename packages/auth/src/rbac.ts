/**
 * Central authorisation check. Deny by default: anything not explicitly granted is refused.
 *
 *   can(ctx, action, resource) -> { allowed: true } | { allowed: false, reason }
 *
 * Order of checks for a tenant user:
 *   tenant status -> role requires MFA -> module entitlement -> role grants -> scopes/ownership
 *   -> subscription (an expired tenant stays readable; changes are refused).
 * Row-level security in Postgres is the second, independent layer: even an allowed action
 * only ever sees the context tenant's rows.
 */
import type { MembershipRole, PlatformRole, TenantStatus } from '@dpdp/database';
import type { AuthzContext, PlatformRequestContext, TenantRequestContext } from './context.js';
import { isEntitled } from './entitlements.js';
import { MODULES, type ModuleKey } from './modules.js';

export { MODULES, type ModuleKey } from './modules.js';

export const ACTIONS = [
  'read',
  'create',
  'update',
  'delete',
  'approve',
  'export',
  'manage',
] as const;
export type Action = (typeof ACTIONS)[number];

export interface Resource {
  module: ModuleKey;
  /** Object owner (membership user id), for ownership-scoped roles. */
  ownerUserId?: string | null;
  departmentId?: string | null;
  auditId?: string | null;
  /**
   * Data Principal rights or consent withdrawal. Stays available while a tenant is suspended
   * or offboarding (blueprint DFD L2 onboarding states).
   */
  essentialRights?: boolean;
  /**
   * The route reads or updates only the caller's OWN rows (their notifications). Any ACTIVE member of
   * the workspace may do it whatever their role grants, and neither the module entitlement nor the
   * subscription write-block applies. Tenant status still does (a suspended tenant's members cannot
   * write), MFA still does, and platform staff under a support grant never qualify.
   */
  ownData?: boolean;
}

export type Decision =
  | { allowed: true }
  | {
      allowed: false;
      reason:
        | 'tenant_closed'
        | 'tenant_suspended'
        | 'mfa_required'
        | 'module_not_entitled'
        | 'subscription_expired'
        | 'role_not_permitted'
        | 'out_of_scope'
        | 'api_scope_missing'
        | 'platform_no_tenant_access';
    };

const ALLOW: Decision = { allowed: true };
const deny = (reason: Extract<Decision, { allowed: false }>['reason']): Decision => ({
  allowed: false,
  reason,
});

/**
 * Roles that must have an MFA-verified session for any tenant action (product owner decision,
 * 17 Dec 2026). MFA is optional for DEPARTMENT_OWNER. Platform staff always need MFA (canPlatform).
 */
export const MFA_REQUIRED_ROLES: ReadonlySet<MembershipRole> = new Set([
  'CLIENT_ADMIN',
  'PRIVACY_OFFICER',
  'CONSULTANT',
  'AUDITOR',
]);

/**
 * Records that are never hard-deleted by any role (legal/audit trail). Their lifecycle ends through
 * state transitions on 'update': close (grievances, incidents, audits), refuse/close (privacy
 * requests), withdraw (consent), expire (evidence). can() also refuses 'delete' on these modules
 * outright, so a future grant cannot reintroduce it.
 */
export const NO_DELETE_MODULES: ReadonlySet<ModuleKey> = new Set([
  'consent',
  'evidence',
  'privacy_requests',
  'grievances',
  'audits',
  'incidents',
]);

/** Modules an auditor may read only through an audit scope that covers them (see tenantUserCan). */
const AUDIT_SCOPED_MODULES: ReadonlySet<ModuleKey> = new Set(['consent']);

const ALL: readonly Action[] = ACTIONS;
const WORK: readonly Action[] = ['read', 'create', 'update', 'delete', 'approve', 'export'];
const CONTRIBUTE: readonly Action[] = ['read', 'create', 'update'];
const READ_EXPORT: readonly Action[] = ['read', 'export'];

function grant(
  modules: readonly ModuleKey[],
  actions: readonly Action[],
): Partial<Record<ModuleKey, readonly Action[]>> {
  return Object.fromEntries(
    modules.map((m) => [
      m,
      NO_DELETE_MODULES.has(m) ? actions.filter((a) => a !== 'delete') : actions,
    ]),
  );
}

const BUSINESS_MODULES = MODULES.filter((m) => m !== 'tenant_admin');

export const ROLE_GRANTS: Readonly<
  Record<MembershipRole, Partial<Record<ModuleKey, readonly Action[]>>>
> = {
  CLIENT_ADMIN: grant(MODULES, ALL),
  PRIVACY_OFFICER: {
    ...grant(BUSINESS_MODULES, WORK),
    // 'manage' on consent opens the D2 admin screens (applications and domains, subject-signing secrets,
    // developer centre, privacy centre settings, webhooks): product owner decision, 22 Dec 2026. Only on
    // consent: tenant_admin stays read-only (changes to members, invitations, support access, languages and
    // API keys are CLIENT_ADMIN's), and 'manage' is not part of WORK.
    ...grant(['consent'], [...WORK, 'manage']),
    tenant_admin: ['read'],
  },
  // External consultant: prepares work, never approves (independent review stays with the client).
  CONSULTANT: {
    ...grant(
      [
        'ropa',
        'inventory',
        'retention',
        'vendors',
        'risk',
        'dpia',
        'compliance',
        'evidence',
        'notices',
      ],
      CONTRIBUTE,
    ),
    reports: ['read'],
  },
  // Contributes to objects they own or that sit in their department scope.
  DEPARTMENT_OWNER: {
    ...grant(
      ['ropa', 'inventory', 'vendors', 'risk', 'compliance', 'evidence', 'incidents'],
      CONTRIBUTE,
    ),
    // Findings they own (D3 findings sit under the audits module): update only. There is deliberately no
    // module-level 'read' on audits: a department owner cannot list or open audits or findings. The update
    // grant works only through the owner-scoped branch of memberCan, so a handler must pass the finding's
    // owner (can(ctx, 'update', { module: 'audits', ownerUserId: finding.ownerUserId })); a call without
    // an owner (an audit engagement itself) or with someone else's is out_of_scope. Never create or delete.
    audits: ['update'],
    // Only requests assigned to them (ownerUserId = assignee); see tenantUserCan.
    privacy_requests: ['read', 'update'],
  },
  AUDITOR: grant(
    [
      'compliance',
      'evidence',
      'audits',
      'reports',
      'ropa',
      'inventory',
      'retention',
      'risk',
      'dpia',
      'vendors',
      'incidents',
      'notices',
      // 'consent' is deliberately absent: it is reachable only via an audit scope (AUDIT_SCOPED_MODULES).
    ],
    READ_EXPORT,
  ),
};

/**
 * SUSPENDED (by the platform operator): members are refused everything except exporting their own
 * data and Data Principal rights (`resource.essentialRights`, the hook the privacy-centre and
 * consent-withdrawal routes set). OFFBOARDING: reads and exports stay open, changes are refused.
 */
function statusDecision(status: TenantStatus, action: Action, resource: Resource): Decision | null {
  if (status === 'CLOSED') return deny('tenant_closed');
  if (resource.essentialRights) return null;
  // SUSPENDED and OFFBOARDING: members keep read and export; every write is refused.
  if ((status === 'SUSPENDED' || status === 'OFFBOARDING') && !READ_EXPORT.includes(action)) {
    return deny('tenant_suspended');
  }
  return null;
}

const WRITE_ACTIONS: ReadonlySet<Action> = new Set([
  'create',
  'update',
  'delete',
  'approve',
  'manage',
]);

/**
 * An expired (or never-subscribed) tenant keeps read access, plus tenant administration so its
 * admin can still manage people and answer support requests, but cannot create, change, delete or
 * approve anything else. Data Principal routes (essentialRights) are never blocked.
 */
function subscriptionDecision(
  billing: TenantRequestContext['billing'],
  action: Action,
  resource: Resource,
): Decision | null {
  if (!WRITE_ACTIONS.has(action)) return null;
  if (resource.essentialRights || resource.module === 'tenant_admin') return null;
  return billing.writable ? null : deny('subscription_expired');
}

function moduleEntitlement(
  ctx: { billing: TenantRequestContext['billing'] },
  resource: Resource,
): Decision | null {
  return isEntitled(ctx, `module.${resource.module}`) ? null : deny('module_not_entitled');
}

/** Platform staff inside a tenant under a support grant: read, plus create/update only if allowed. */
function supportCan(ctx: TenantRequestContext, action: Action, resource: Resource): Decision {
  if (!ctx.mfa) return deny('mfa_required');
  if (resource.ownData) return deny('role_not_permitted'); // staff have no membership, so no own data
  const entitlement = moduleEntitlement(ctx, resource);
  if (entitlement) return entitlement;
  const allowed: readonly Action[] = ctx.support?.allowWrite
    ? ['read', 'create', 'update']
    : ['read'];
  if (!allowed.includes(action)) return deny('role_not_permitted');
  return subscriptionDecision(ctx.billing, action, resource) ?? ALLOW;
}

function tenantUserCan(ctx: TenantRequestContext, action: Action, resource: Resource): Decision {
  const status = statusDecision(ctx.tenantStatus, action, resource);
  if (status) return status;
  if (ctx.support) return supportCan(ctx, action, resource);
  // No role means no grants: deny by default.
  if (!ctx.role) return deny('role_not_permitted');
  const decision = memberCan(ctx, ctx.role, action, resource);
  if (!decision.allowed) return decision;
  if (resource.ownData) return ALLOW;
  return subscriptionDecision(ctx.billing, action, resource) ?? ALLOW;
}

function memberCan(
  ctx: TenantRequestContext,
  role: MembershipRole,
  action: Action,
  resource: Resource,
): Decision {
  if (MFA_REQUIRED_ROLES.has(role) && !ctx.mfa) return deny('mfa_required');
  if (resource.ownData) {
    return action === 'read' || action === 'update' ? ALLOW : deny('role_not_permitted');
  }
  const entitlement = moduleEntitlement(ctx, resource);
  if (entitlement) return entitlement;
  if (action === 'delete' && NO_DELETE_MODULES.has(resource.module)) {
    return deny('role_not_permitted');
  }
  const auditScopes =
    role === 'AUDITOR' ? ctx.scopes.filter((s) => s.type === 'AUDIT').map((s) => s.value) : [];
  const allowed = ROLE_GRANTS[role][resource.module];
  const coveredByAudit =
    role === 'AUDITOR' &&
    AUDIT_SCOPED_MODULES.has(resource.module) &&
    READ_EXPORT.includes(action) &&
    resource.auditId != null &&
    auditScopes.includes(resource.auditId);
  if (!allowed?.includes(action) && !coveredByAudit) return deny('role_not_permitted');

  if (role === 'CLIENT_ADMIN' || role === 'PRIVACY_OFFICER') return ALLOW;

  // MODULE scope rows narrow the role's default modules.
  const moduleScopes = ctx.scopes.filter((s) => s.type === 'MODULE').map((s) => s.value);
  if (moduleScopes.length > 0 && !moduleScopes.includes(resource.module))
    return deny('out_of_scope');

  if (role === 'AUDITOR') {
    // An auditor with no AUDIT scope has no engagement to work on: denied everywhere.
    if (auditScopes.length === 0) return deny('out_of_scope');
    if (
      resource.module === 'audits' &&
      (!resource.auditId || !auditScopes.includes(resource.auditId))
    ) {
      return deny('out_of_scope');
    }
    return ALLOW;
  }

  if (role === 'DEPARTMENT_OWNER') {
    const departments = ctx.scopes.filter((s) => s.type === 'DEPARTMENT').map((s) => s.value);
    const isObject = resource.ownerUserId !== undefined || resource.departmentId !== undefined;
    if (!isObject) {
      // Module-level create only. List reads must carry the owner/department filter they apply
      // (ownerUserId = caller, or departmentId within their scope); an unfiltered read is refused.
      return action === 'create' ? ALLOW : deny('out_of_scope');
    }
    const owns = resource.ownerUserId != null && resource.ownerUserId === ctx.userId;
    // Privacy requests are visible only to their assignee, never by department.
    const inDepartment =
      resource.module !== 'privacy_requests' &&
      resource.departmentId != null &&
      departments.includes(resource.departmentId);
    return owns || inDepartment ? ALLOW : deny('out_of_scope');
  }

  return ALLOW; // CONSULTANT within role grants and module scopes
}

/** Central check for every tenant-data action. Platform operators are always refused. */
export function can(ctx: AuthzContext, action: Action, resource: Resource): Decision {
  switch (ctx.kind) {
    case 'platform':
      return deny('platform_no_tenant_access');
    case 'tenant':
      return tenantUserCan(ctx, action, resource);
    case 'api_key': {
      const status = statusDecision(ctx.tenantStatus, action, resource);
      if (status) return status;
      const entitlement = moduleEntitlement(ctx, resource);
      if (entitlement) return entitlement;
      const needed = `${resource.module}:${action === 'read' ? 'read' : 'write'}`;
      if (!ctx.scopes.has(needed)) return deny('api_scope_missing');
      return subscriptionDecision(ctx.billing, action, resource) ?? ALLOW;
    }
    case 'site_key': {
      const status = statusDecision(ctx.tenantStatus, action, resource);
      if (status) return status;
      // The tenant must still hold the module. Recording a Data Principal's consent is never held
      // back by the tenant's subscription state (no write block here).
      const entitlement = moduleEntitlement(ctx, resource);
      if (entitlement) return entitlement;
      // The public SDK may read notices and record consent decisions, nothing else. Withdrawal is
      // NOT granted here: POST /consent/withdraw authorises it route-locally (canWithdrawConsent).
      if (resource.module === 'notices' && action === 'read') return ALLOW;
      if (resource.module === 'consent' && action === 'create') return ALLOW;
      return deny('role_not_permitted');
    }
    default:
      return deny('role_not_permitted');
  }
}

// ---- Platform console ---------------------------------------------------------

export type PlatformAction =
  | 'tenants.read'
  | 'tenants.manage'
  | 'plans.manage'
  | 'staff.manage'
  | 'support.request'
  | 'audit.verify'
  | 'catalogue.read'
  | 'catalogue.manage';

/**
 * tenants.manage: suspend / reactivate. plans.manage: manual subscriptions and entitlement overrides.
 * support.request: ask a tenant for time-bound access (any staff role; the tenant still has to approve).
 * audit.verify: recompute the platform ledger's hash chain.
 * catalogue.read: see catalogue versions and their content (read-only). catalogue.manage: import, publish, retire and
 * delete draft catalogue versions. Publishing needs the GRC owner's approval first; only SUPER_ADMIN may do it.
 */
const PLATFORM_GRANTS: Readonly<Record<PlatformRole, readonly PlatformAction[]>> = {
  SUPER_ADMIN: [
    'tenants.read',
    'tenants.manage',
    'plans.manage',
    'staff.manage',
    'support.request',
    'audit.verify',
    'catalogue.read',
    'catalogue.manage',
  ],
  OPERATOR: ['tenants.read', 'tenants.manage', 'support.request', 'catalogue.read'],
  SUPPORT: ['tenants.read', 'support.request', 'catalogue.read'],
};

/** Platform staff always need an MFA-verified session. */
export function canPlatform(ctx: PlatformRequestContext, action: PlatformAction): Decision {
  if (!ctx.mfa) return deny('mfa_required');
  return PLATFORM_GRANTS[ctx.staffRole].includes(action) ? ALLOW : deny('role_not_permitted');
}
