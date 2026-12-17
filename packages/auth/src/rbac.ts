/**
 * Central authorisation check. Deny by default: anything not explicitly granted is refused.
 *
 *   can(ctx, action, resource) -> { allowed: true } | { allowed: false, reason }
 *
 * Order of checks for a tenant user:
 *   tenant status -> role requires MFA -> module entitlement -> role grants -> scopes/ownership.
 * Row-level security in Postgres is the second, independent layer: even an allowed action
 * only ever sees the context tenant's rows.
 */
import type { MembershipRole, PlatformRole, TenantStatus } from '@dpdp/database';
import type { AuthzContext, PlatformRequestContext, TenantRequestContext } from './context.js';

export const MODULES = [
  'tenant_admin',
  'consent',
  'notices',
  'privacy_requests',
  'grievances',
  'ropa',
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

/** Modules that need no plan entitlement. */
const ALWAYS_ENTITLED: ReadonlySet<ModuleKey> = new Set(['tenant_admin']);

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
  PRIVACY_OFFICER: { ...grant(BUSINESS_MODULES, WORK), tenant_admin: ['read'] },
  // External consultant: prepares work, never approves (independent review stays with the client).
  CONSULTANT: {
    ...grant(['ropa', 'vendors', 'risk', 'dpia', 'compliance', 'evidence', 'notices'], CONTRIBUTE),
    reports: ['read'],
  },
  // Contributes to objects they own or that sit in their department scope.
  DEPARTMENT_OWNER: {
    ...grant(['ropa', 'vendors', 'risk', 'compliance', 'evidence', 'incidents'], CONTRIBUTE),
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

function statusDecision(status: TenantStatus, action: Action, resource: Resource): Decision | null {
  if (status === 'CLOSED') return deny('tenant_closed');
  if (
    (status === 'SUSPENDED' || status === 'OFFBOARDING') &&
    !READ_EXPORT.includes(action) &&
    !resource.essentialRights
  ) {
    return deny('tenant_suspended');
  }
  return null;
}

function tenantUserCan(ctx: TenantRequestContext, action: Action, resource: Resource): Decision {
  const status = statusDecision(ctx.tenantStatus, action, resource);
  if (status) return status;
  if (MFA_REQUIRED_ROLES.has(ctx.role) && !ctx.mfa) return deny('mfa_required');
  if (!ALWAYS_ENTITLED.has(resource.module) && !ctx.entitlements.has(`module.${resource.module}`)) {
    return deny('module_not_entitled');
  }
  if (action === 'delete' && NO_DELETE_MODULES.has(resource.module)) {
    return deny('role_not_permitted');
  }
  const auditScopes =
    ctx.role === 'AUDITOR' ? ctx.scopes.filter((s) => s.type === 'AUDIT').map((s) => s.value) : [];
  const allowed = ROLE_GRANTS[ctx.role][resource.module];
  const coveredByAudit =
    ctx.role === 'AUDITOR' &&
    AUDIT_SCOPED_MODULES.has(resource.module) &&
    READ_EXPORT.includes(action) &&
    resource.auditId != null &&
    auditScopes.includes(resource.auditId);
  if (!allowed?.includes(action) && !coveredByAudit) return deny('role_not_permitted');

  if (ctx.role === 'CLIENT_ADMIN' || ctx.role === 'PRIVACY_OFFICER') return ALLOW;

  // MODULE scope rows narrow the role's default modules.
  const moduleScopes = ctx.scopes.filter((s) => s.type === 'MODULE').map((s) => s.value);
  if (moduleScopes.length > 0 && !moduleScopes.includes(resource.module))
    return deny('out_of_scope');

  if (ctx.role === 'AUDITOR') {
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

  if (ctx.role === 'DEPARTMENT_OWNER') {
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
      const needed = `${resource.module}:${action === 'read' ? 'read' : 'write'}`;
      return ctx.scopes.has(needed) ? ALLOW : deny('api_scope_missing');
    }
    case 'site_key': {
      const status = statusDecision(ctx.tenantStatus, action, resource);
      if (status) return status;
      // The public SDK may read notices, record consent decisions and withdraw consent (the
      // 'update' lifecycle step of the consent module, see NO_DELETE_MODULES), nothing else.
      if (resource.module === 'notices' && action === 'read') return ALLOW;
      if (resource.module === 'consent' && (action === 'create' || action === 'update')) {
        return ALLOW;
      }
      return deny('role_not_permitted');
    }
    default:
      return deny('role_not_permitted');
  }
}

// ---- Platform console ---------------------------------------------------------

export type PlatformAction = 'tenants.read' | 'tenants.manage' | 'plans.manage' | 'staff.manage';

const PLATFORM_GRANTS: Readonly<Record<PlatformRole, readonly PlatformAction[]>> = {
  SUPER_ADMIN: ['tenants.read', 'tenants.manage', 'plans.manage', 'staff.manage'],
  OPERATOR: ['tenants.read', 'tenants.manage'],
  SUPPORT: ['tenants.read'],
};

/** Platform staff always need an MFA-verified session. */
export function canPlatform(ctx: PlatformRequestContext, action: PlatformAction): Decision {
  if (!ctx.mfa) return deny('mfa_required');
  return PLATFORM_GRANTS[ctx.staffRole].includes(action) ? ALLOW : deny('role_not_permitted');
}
