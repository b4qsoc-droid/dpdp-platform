/** Unit tests for the central can() check: deny by default. */
import { randomUUID } from 'node:crypto';
import type { MembershipRole, PlatformRole, TenantStatus } from '@dpdp/database';
import { mintPlatformContext, mintTenantContext } from '@dpdp/database/internal';
import { describe, expect, it } from 'vitest';
import type {
  PlatformRequestContext,
  SessionInfo,
  SiteKeyRequestContext,
  TenantRequestContext,
} from '../src/context.js';
import { ACTIONS, MODULES, NO_DELETE_MODULES, ROLE_GRANTS, can, canPlatform } from '../src/rbac.js';
import { testBilling } from './support/billing.js';

const session = {} as SessionInfo;

function tenantCtx(
  role: MembershipRole,
  opts: {
    mfa?: boolean;
    status?: TenantStatus;
    entitlements?: string[];
    billing?: TenantRequestContext['billing'];
    scopes?: { type: 'DEPARTMENT' | 'MODULE' | 'AUDIT' | 'ASSESSMENT'; value: string }[];
  } = {},
): TenantRequestContext {
  const userId = randomUUID();
  const tenantId = randomUUID();
  return {
    kind: 'tenant',
    requestId: 'r',
    session,
    db: mintTenantContext({
      tenantId,
      userId,
      actorType: 'USER',
      actorId: userId,
      source: 'session',
      requestId: 'r',
      ipHash: null,
      userAgentHash: null,
    }),
    tenantId,
    userId,
    membershipId: randomUUID(),
    role,
    scopes: opts.scopes ?? [],
    tenantStatus: opts.status ?? 'ACTIVE',
    billing: opts.billing ?? testBilling(opts.entitlements ?? MODULES.map((m) => `module.${m}`)),
    support: null,
    mfa: opts.mfa ?? true,
  };
}

function platformCtx(role: PlatformRole, mfa = true): PlatformRequestContext {
  const userId = randomUUID();
  return {
    kind: 'platform',
    requestId: 'r',
    session,
    platform: mintPlatformContext({
      userId,
      staffId: randomUUID(),
      role,
      requestId: 'r',
      ipHash: null,
    }),
    staffRole: role,
    mfa,
  };
}

describe('can(): tenant users', () => {
  it('denies anything the role matrix does not grant (exhaustive)', () => {
    for (const role of Object.keys(ROLE_GRANTS) as MembershipRole[]) {
      const ctx = tenantCtx(role);
      for (const module of MODULES) {
        for (const action of ACTIONS) {
          const granted = ROLE_GRANTS[role][module]?.includes(action) ?? false;
          const decision = can(ctx, action, { module, ownerUserId: ctx.userId });
          if (!granted)
            expect(decision, `${role} ${action} ${module}`).toEqual({
              allowed: false,
              reason: 'role_not_permitted',
            });
        }
      }
    }
  });

  it.each(['CLIENT_ADMIN', 'PRIVACY_OFFICER', 'CONSULTANT', 'AUDITOR'] as const)(
    '%s needs an MFA-verified session for every action',
    (role) => {
      const ctx = tenantCtx(role, { mfa: false });
      for (const module of MODULES) {
        for (const action of ACTIONS) {
          expect(
            can(ctx, action, { module, ownerUserId: ctx.userId }),
            `${module} ${action}`,
          ).toEqual({ allowed: false, reason: 'mfa_required' });
        }
      }
    },
  );

  it('MFA is optional for DEPARTMENT_OWNER', () => {
    const ctx = tenantCtx('DEPARTMENT_OWNER', { mfa: false });
    expect(can(ctx, 'read', { module: 'ropa', ownerUserId: ctx.userId })).toEqual({
      allowed: true,
    });
    expect(can(ctx, 'update', { module: 'ropa', ownerUserId: ctx.userId })).toEqual({
      allowed: true,
    });
  });

  it('client admin with MFA can manage the tenant', () => {
    expect(can(tenantCtx('CLIENT_ADMIN'), 'manage', { module: 'tenant_admin' })).toEqual({
      allowed: true,
    });
  });

  it('module entitlements gate business modules (tenant_admin always available)', () => {
    const ctx = tenantCtx('PRIVACY_OFFICER', { entitlements: ['module.consent'] });
    expect(can(ctx, 'read', { module: 'consent' })).toEqual({ allowed: true });
    expect(can(ctx, 'read', { module: 'ropa' })).toEqual({
      allowed: false,
      reason: 'module_not_entitled',
    });
    expect(can(ctx, 'read', { module: 'tenant_admin' })).toEqual({ allowed: true });
  });

  it('tenant status: closed denies all, suspended allows read/export (and essential rights) but no writes', () => {
    expect(
      can(tenantCtx('CLIENT_ADMIN', { status: 'CLOSED' }), 'read', { module: 'consent' }),
    ).toEqual({ allowed: false, reason: 'tenant_closed' });
    const suspended = tenantCtx('PRIVACY_OFFICER', { status: 'SUSPENDED' });
    expect(can(suspended, 'read', { module: 'consent' })).toEqual({ allowed: true });
    expect(can(suspended, 'export', { module: 'consent' })).toEqual({ allowed: true });
    expect(can(suspended, 'create', { module: 'consent' })).toEqual({
      allowed: false,
      reason: 'tenant_suspended',
    });
    expect(can(suspended, 'update', { module: 'privacy_requests', essentialRights: true })).toEqual(
      { allowed: true },
    );
  });

  it('department owner: own or in-scope objects only', () => {
    const dept = randomUUID();
    const ctx = tenantCtx('DEPARTMENT_OWNER', { scopes: [{ type: 'DEPARTMENT', value: dept }] });
    expect(can(ctx, 'update', { module: 'ropa', ownerUserId: ctx.userId })).toEqual({
      allowed: true,
    });
    expect(can(ctx, 'update', { module: 'ropa', departmentId: dept })).toEqual({ allowed: true });
    expect(
      can(ctx, 'update', { module: 'ropa', ownerUserId: randomUUID(), departmentId: randomUUID() }),
    ).toEqual({
      allowed: false,
      reason: 'out_of_scope',
    });
    expect(can(ctx, 'update', { module: 'ropa' })).toEqual({
      allowed: false,
      reason: 'out_of_scope',
    });
    // Unfiltered module-level list reads are refused; the filter must be named.
    expect(can(ctx, 'read', { module: 'ropa' })).toEqual({
      allowed: false,
      reason: 'out_of_scope',
    });
    expect(can(ctx, 'read', { module: 'ropa', ownerUserId: ctx.userId })).toEqual({
      allowed: true,
    });
    expect(can(ctx, 'read', { module: 'ropa', departmentId: dept })).toEqual({ allowed: true });
    expect(can(ctx, 'read', { module: 'ropa', departmentId: randomUUID() })).toEqual({
      allowed: false,
      reason: 'out_of_scope',
    });
    expect(can(ctx, 'create', { module: 'ropa' })).toEqual({ allowed: true });
  });

  it('department owner: privacy requests only when assigned to them', () => {
    const dept = randomUUID();
    const ctx = tenantCtx('DEPARTMENT_OWNER', { scopes: [{ type: 'DEPARTMENT', value: dept }] });
    for (const action of ['read', 'update'] as const) {
      expect(can(ctx, action, { module: 'privacy_requests', ownerUserId: ctx.userId })).toEqual({
        allowed: true,
      });
      expect(
        can(ctx, action, {
          module: 'privacy_requests',
          ownerUserId: randomUUID(),
          departmentId: dept,
        }),
      ).toEqual({ allowed: false, reason: 'out_of_scope' });
      expect(can(ctx, action, { module: 'privacy_requests' })).toEqual({
        allowed: false,
        reason: 'out_of_scope',
      });
    }
    for (const action of ['create', 'delete', 'approve', 'export', 'manage'] as const) {
      expect(can(ctx, action, { module: 'privacy_requests', ownerUserId: ctx.userId })).toEqual({
        allowed: false,
        reason: 'role_not_permitted',
      });
    }
  });

  it('nobody can delete consent, evidence, privacy requests, grievances, audits or incidents', () => {
    expect([...NO_DELETE_MODULES].sort()).toEqual(
      ['audits', 'consent', 'evidence', 'grievances', 'incidents', 'privacy_requests'].sort(),
    );
    for (const role of Object.keys(ROLE_GRANTS) as MembershipRole[]) {
      const auditId = randomUUID();
      const ctx = tenantCtx(role, { scopes: [{ type: 'AUDIT', value: auditId }] });
      for (const module of NO_DELETE_MODULES) {
        expect(ROLE_GRANTS[role][module] ?? [], `${role} ${module}`).not.toContain('delete');
        expect(
          can(ctx, 'delete', { module, ownerUserId: ctx.userId, auditId }),
          `${role} ${module}`,
        ).toEqual({ allowed: false, reason: 'role_not_permitted' });
      }
    }
    // Other modules keep delete for the roles that had it.
    expect(can(tenantCtx('CLIENT_ADMIN'), 'delete', { module: 'ropa' })).toEqual({ allowed: true });
    expect(can(tenantCtx('PRIVACY_OFFICER'), 'delete', { module: 'vendors' })).toEqual({
      allowed: true,
    });
  });

  it('auditor with no audit scope is denied everywhere', () => {
    const ctx = tenantCtx('AUDITOR');
    for (const module of MODULES) {
      for (const action of ['read', 'export'] as const) {
        const granted = ROLE_GRANTS.AUDITOR[module]?.includes(action) ?? false;
        expect(can(ctx, action, { module, auditId: randomUUID() }), `${module} ${action}`).toEqual({
          allowed: false,
          reason: granted ? 'out_of_scope' : 'role_not_permitted',
        });
      }
    }
    // A MODULE or DEPARTMENT scope is not an audit scope.
    const moduleOnly = tenantCtx('AUDITOR', { scopes: [{ type: 'MODULE', value: 'ropa' }] });
    expect(can(moduleOnly, 'read', { module: 'ropa' })).toEqual({
      allowed: false,
      reason: 'out_of_scope',
    });
  });

  it('auditor reads consent only through an audit scope that covers it', () => {
    expect(ROLE_GRANTS.AUDITOR.consent).toBeUndefined();
    const auditId = randomUUID();
    const auditor = tenantCtx('AUDITOR', { scopes: [{ type: 'AUDIT', value: auditId }] });
    expect(can(auditor, 'read', { module: 'consent', auditId })).toEqual({ allowed: true });
    expect(can(auditor, 'export', { module: 'consent', auditId })).toEqual({ allowed: true });
    expect(can(auditor, 'read', { module: 'consent' })).toEqual({
      allowed: false,
      reason: 'role_not_permitted',
    });
    expect(can(auditor, 'read', { module: 'consent', auditId: randomUUID() })).toEqual({
      allowed: false,
      reason: 'role_not_permitted',
    });
    expect(can(auditor, 'update', { module: 'consent', auditId })).toEqual({
      allowed: false,
      reason: 'role_not_permitted',
    });
    // Still subject to MODULE scopes and entitlements.
    const narrowed = tenantCtx('AUDITOR', {
      scopes: [
        { type: 'AUDIT', value: auditId },
        { type: 'MODULE', value: 'ropa' },
      ],
    });
    expect(can(narrowed, 'read', { module: 'consent', auditId })).toEqual({
      allowed: false,
      reason: 'out_of_scope',
    });
  });

  it('module and audit scopes narrow consultants and auditors', () => {
    const consultant = tenantCtx('CONSULTANT', { scopes: [{ type: 'MODULE', value: 'ropa' }] });
    expect(can(consultant, 'update', { module: 'ropa' })).toEqual({ allowed: true });
    expect(can(consultant, 'update', { module: 'risk' })).toEqual({
      allowed: false,
      reason: 'out_of_scope',
    });
    expect(can(consultant, 'approve', { module: 'ropa' })).toEqual({
      allowed: false,
      reason: 'role_not_permitted',
    });

    const auditId = randomUUID();
    const auditor = tenantCtx('AUDITOR', { scopes: [{ type: 'AUDIT', value: auditId }] });
    expect(can(auditor, 'read', { module: 'audits', auditId })).toEqual({ allowed: true });
    expect(can(auditor, 'read', { module: 'audits', auditId: randomUUID() })).toEqual({
      allowed: false,
      reason: 'out_of_scope',
    });
    expect(can(auditor, 'update', { module: 'evidence' })).toEqual({
      allowed: false,
      reason: 'role_not_permitted',
    });
  });
});

describe('can(): site key', () => {
  const tenantId = randomUUID();
  const site = (tenantStatus: TenantStatus = 'ACTIVE'): SiteKeyRequestContext => ({
    kind: 'site_key',
    requestId: 'r',
    db: mintTenantContext({
      tenantId,
      userId: null,
      actorType: 'WEB_SDK',
      actorId: randomUUID(),
      source: 'site_key',
      requestId: 'r',
      ipHash: null,
      userAgentHash: null,
    }),
    tenantId,
    applicationId: randomUUID(),
    origin: 'https://site.example.test',
    tenantStatus,
    billing: testBilling(MODULES.map((m) => `module.${m}`)),
  });

  it('may read notices and record consent (create); nothing else (withdrawal is route-local)', () => {
    const ctx = site();
    const allowed = new Set(['notices:read', 'consent:create']);
    for (const module of MODULES) {
      for (const action of ACTIONS) {
        expect(can(ctx, action, { module }).allowed, `${module}:${action}`).toBe(
          allowed.has(`${module}:${action}`),
        );
      }
    }
  });

  it('still honours tenant status: closed denies, suspended allows essential rights only', () => {
    expect(can(site('CLOSED'), 'create', { module: 'consent' }).allowed).toBe(false);
    expect(can(site('SUSPENDED'), 'create', { module: 'consent' }).allowed).toBe(false);
    expect(
      can(site('SUSPENDED'), 'create', { module: 'consent', essentialRights: true }).allowed,
    ).toBe(true);
    expect(can(site(), 'update', { module: 'consent', essentialRights: true }).allowed).toBe(false);
  });
});

describe('can(): own-data resources (notification inbox)', () => {
  const inbox = { module: 'tenant_admin', ownData: true } as const;
  const roles: MembershipRole[] = [
    'CLIENT_ADMIN',
    'PRIVACY_OFFICER',
    'CONSULTANT',
    'DEPARTMENT_OWNER',
    'AUDITOR',
  ];

  it('any member may read and update, whatever the role grants, module entitlement or scopes', () => {
    for (const role of roles) {
      const ctx = tenantCtx(role, { entitlements: [] });
      expect(can(ctx, 'read', inbox), role).toEqual({ allowed: true });
      expect(can(ctx, 'update', inbox), role).toEqual({ allowed: true });
    }
  });

  it('nothing beyond read and update, and still no MFA bypass', () => {
    const ctx = tenantCtx('CLIENT_ADMIN');
    for (const action of ['create', 'delete', 'approve', 'export', 'manage'] as const) {
      expect(can(ctx, action, inbox), action).toEqual({
        allowed: false,
        reason: 'role_not_permitted',
      });
    }
    expect(can(tenantCtx('AUDITOR', { mfa: false }), 'read', inbox)).toEqual({
      allowed: false,
      reason: 'mfa_required',
    });
  });

  it('tenant status still applies: suspended keeps read only, closed refuses all', () => {
    const suspended = tenantCtx('PRIVACY_OFFICER', { status: 'SUSPENDED' });
    expect(can(suspended, 'read', inbox)).toEqual({ allowed: true });
    expect(can(suspended, 'update', inbox)).toEqual({ allowed: false, reason: 'tenant_suspended' });
    const closed = tenantCtx('CLIENT_ADMIN', { status: 'CLOSED' });
    expect(can(closed, 'read', inbox)).toEqual({ allowed: false, reason: 'tenant_closed' });
  });

  it('a member without a role gets nothing', () => {
    const ctx = { ...tenantCtx('CLIENT_ADMIN'), role: null };
    expect(can(ctx, 'read', inbox)).toEqual({ allowed: false, reason: 'role_not_permitted' });
  });

  it('is not a back door: the flag is ignored for resources that do not set it', () => {
    const ctx = tenantCtx('DEPARTMENT_OWNER', { entitlements: [] });
    expect(can(ctx, 'read', { module: 'tenant_admin' }).allowed).toBe(false);
  });
});

describe('can(): platform operator', () => {
  it('never gets tenant data access, whatever the role', () => {
    for (const role of ['SUPER_ADMIN', 'OPERATOR', 'SUPPORT'] as const) {
      for (const module of MODULES) {
        expect(can(platformCtx(role), 'read', { module })).toEqual({
          allowed: false,
          reason: 'platform_no_tenant_access',
        });
      }
    }
  });

  it('canPlatform requires MFA and the role grant', () => {
    expect(canPlatform(platformCtx('SUPPORT'), 'tenants.read')).toEqual({ allowed: true });
    expect(canPlatform(platformCtx('SUPPORT'), 'tenants.manage')).toEqual({
      allowed: false,
      reason: 'role_not_permitted',
    });
    expect(canPlatform(platformCtx('SUPER_ADMIN', false), 'tenants.read')).toEqual({
      allowed: false,
      reason: 'mfa_required',
    });
  });
});

describe('can(): inventory, retention and findings (D3 module keys)', () => {
  it('has the two new module keys, and every module still needs its entitlement', () => {
    expect(MODULES).toEqual(expect.arrayContaining(['inventory', 'retention']));
    const noPlan = tenantCtx('CLIENT_ADMIN', { entitlements: [] });
    expect(can(noPlan, 'read', { module: 'inventory' })).toEqual({
      allowed: false,
      reason: 'module_not_entitled',
    });
    expect(can(noPlan, 'read', { module: 'retention' })).toEqual({
      allowed: false,
      reason: 'module_not_entitled',
    });
  });

  it('role grants for inventory and retention', () => {
    for (const module of ['inventory', 'retention'] as const) {
      expect(can(tenantCtx('CLIENT_ADMIN'), 'delete', { module })).toEqual({ allowed: true });
      expect(can(tenantCtx('PRIVACY_OFFICER'), 'approve', { module })).toEqual({ allowed: true });
      expect(can(tenantCtx('CONSULTANT'), 'update', { module })).toEqual({ allowed: true });
      expect(can(tenantCtx('CONSULTANT'), 'approve', { module })).toEqual({
        allowed: false,
        reason: 'role_not_permitted',
      });
      const auditor = tenantCtx('AUDITOR', { scopes: [{ type: 'AUDIT', value: randomUUID() }] });
      expect(can(auditor, 'export', { module })).toEqual({ allowed: true });
      expect(can(auditor, 'update', { module })).toEqual({
        allowed: false,
        reason: 'role_not_permitted',
      });
    }
  });

  it('a department owner works on inventory they own but has no retention access', () => {
    const owner = tenantCtx('DEPARTMENT_OWNER');
    expect(can(owner, 'update', { module: 'inventory', ownerUserId: owner.userId })).toEqual({
      allowed: true,
    });
    expect(can(owner, 'update', { module: 'inventory', ownerUserId: randomUUID() })).toEqual({
      allowed: false,
      reason: 'out_of_scope',
    });
    expect(can(owner, 'read', { module: 'retention', ownerUserId: owner.userId })).toEqual({
      allowed: false,
      reason: 'role_not_permitted',
    });
  });

  it('a department owner may update findings they own and has no read access to audits or findings', () => {
    const owner = tenantCtx('DEPARTMENT_OWNER');
    const mine = { module: 'audits', ownerUserId: owner.userId } as const;
    expect(can(owner, 'update', mine)).toEqual({ allowed: true });
    // No read grant at all: not even their own finding, and not a module-level read.
    expect(can(owner, 'read', mine)).toEqual({ allowed: false, reason: 'role_not_permitted' });
    expect(can(owner, 'read', { module: 'audits' })).toEqual({
      allowed: false,
      reason: 'role_not_permitted',
    });
    expect(ROLE_GRANTS.DEPARTMENT_OWNER.audits).toEqual(['update']);
    // somebody else's finding, and a resource with no owner (an audit engagement itself)
    expect(can(owner, 'update', { module: 'audits', ownerUserId: randomUUID() })).toEqual({
      allowed: false,
      reason: 'out_of_scope',
    });
    expect(can(owner, 'update', { module: 'audits' })).toEqual({
      allowed: false,
      reason: 'out_of_scope',
    });
    for (const action of ['read', 'create', 'delete', 'approve', 'export', 'manage'] as const) {
      expect(can(owner, action, mine), action).toEqual({
        allowed: false,
        reason: 'role_not_permitted',
      });
    }
  });
});

describe('can(): consent:manage opens the D2 admin screens to PRIVACY_OFFICER (product owner, 22 Dec 2026)', () => {
  const MANAGE_CONSENT = { module: 'consent' } as const;
  const MANAGE_TENANT = { module: 'tenant_admin' } as const;

  /** Staff inside the tenant under an approved support grant (as resolve.ts builds it). */
  function supportCtx(allowWrite: boolean, mfa = true): TenantRequestContext {
    const base = tenantCtx('CLIENT_ADMIN', { mfa });
    return {
      ...base,
      membershipId: null,
      role: null,
      support: {
        grantId: randomUUID(),
        allowWrite,
        platform: mintPlatformContext({
          userId: base.userId,
          staffId: randomUUID(),
          role: 'SUPPORT',
          requestId: 'r',
          ipHash: null,
        }),
      },
    };
  }

  it('the grant diff: PRIVACY_OFFICER gets manage on consent and on nothing else; no other role changes', () => {
    expect(ROLE_GRANTS.PRIVACY_OFFICER.consent).toEqual([
      'read',
      'create',
      'update',
      'approve',
      'export',
      'manage',
    ]);
    expect(ROLE_GRANTS.PRIVACY_OFFICER.tenant_admin).toEqual(['read']);
    // Who holds 'manage', and where: CLIENT_ADMIN everywhere, PRIVACY_OFFICER on consent only, nobody else.
    for (const role of Object.keys(ROLE_GRANTS) as MembershipRole[]) {
      const managed = MODULES.filter((m) => ROLE_GRANTS[role][m]?.includes('manage'));
      const expected =
        role === 'CLIENT_ADMIN' ? [...MODULES] : role === 'PRIVACY_OFFICER' ? ['consent'] : [];
      expect(managed, role).toEqual(expected);
    }
  });

  it('PRIVACY_OFFICER may manage consent but is still refused manage on tenant_admin', () => {
    const officer = tenantCtx('PRIVACY_OFFICER');
    expect(can(officer, 'manage', MANAGE_CONSENT)).toEqual({ allowed: true });
    expect(can(officer, 'manage', MANAGE_TENANT)).toEqual({
      allowed: false,
      reason: 'role_not_permitted',
    });
    expect(can(officer, 'read', MANAGE_TENANT)).toEqual({ allowed: true });
    expect(can(tenantCtx('CLIENT_ADMIN'), 'manage', MANAGE_CONSENT)).toEqual({ allowed: true });
  });

  it('DEPARTMENT_OWNER, CONSULTANT and AUDITOR (even with an audit scope naming the audit) are refused', () => {
    const auditId = randomUUID();
    const others = [
      tenantCtx('DEPARTMENT_OWNER'),
      tenantCtx('CONSULTANT'),
      tenantCtx('AUDITOR', { scopes: [{ type: 'AUDIT', value: auditId }] }),
    ];
    for (const ctx of others) {
      for (const resource of [
        MANAGE_CONSENT,
        { module: 'consent', ownerUserId: ctx.userId },
        { module: 'consent', auditId },
      ] as const) {
        expect(can(ctx, 'manage', resource), `${ctx.role} ${JSON.stringify(resource)}`).toEqual({
          allowed: false,
          reason: 'role_not_permitted',
        });
      }
    }
  });

  it('a PRIVACY_OFFICER without an MFA-verified session is refused', () => {
    expect(can(tenantCtx('PRIVACY_OFFICER', { mfa: false }), 'manage', MANAGE_CONSENT)).toEqual({
      allowed: false,
      reason: 'mfa_required',
    });
  });

  it('tenant status applies as to any consent write: suspended and offboarding refuse, closed refuses', () => {
    for (const role of ['CLIENT_ADMIN', 'PRIVACY_OFFICER'] as const) {
      for (const status of ['SUSPENDED', 'OFFBOARDING'] as const) {
        expect(
          can(tenantCtx(role, { status }), 'manage', MANAGE_CONSENT),
          `${role} ${status}`,
        ).toEqual({ allowed: false, reason: 'tenant_suspended' });
      }
      expect(can(tenantCtx(role, { status: 'CLOSED' }), 'manage', MANAGE_CONSENT)).toEqual({
        allowed: false,
        reason: 'tenant_closed',
      });
    }
  });

  it('needs the module.consent entitlement (unlike tenant_admin, which is always granted)', () => {
    for (const role of ['CLIENT_ADMIN', 'PRIVACY_OFFICER'] as const) {
      const ctx = tenantCtx(role, { entitlements: ['module.ropa'] });
      expect(can(ctx, 'manage', MANAGE_CONSENT), role).toEqual({
        allowed: false,
        reason: 'module_not_entitled',
      });
    }
    expect(can(tenantCtx('CLIENT_ADMIN', { entitlements: [] }), 'manage', MANAGE_TENANT)).toEqual({
      allowed: true,
    });
  });

  it('an expired subscription blocks it like any consent write (tenant_admin is exempt, consent is not)', () => {
    const expired = testBilling(
      MODULES.map((m) => `module.${m}`),
      { status: 'EXPIRED' },
    );
    for (const role of ['CLIENT_ADMIN', 'PRIVACY_OFFICER'] as const) {
      expect(can(tenantCtx(role, { billing: expired }), 'manage', MANAGE_CONSENT), role).toEqual({
        allowed: false,
        reason: 'subscription_expired',
      });
      expect(can(tenantCtx(role, { billing: expired }), 'read', MANAGE_CONSENT)).toEqual({
        allowed: true,
      });
    }
    expect(can(tenantCtx('CLIENT_ADMIN', { billing: expired }), 'manage', MANAGE_TENANT)).toEqual({
      allowed: true,
    });
  });

  it('platform staff under a support grant never get manage, on consent or tenant_admin, even with write access', () => {
    for (const allowWrite of [false, true]) {
      const staff = supportCtx(allowWrite);
      for (const resource of [MANAGE_CONSENT, MANAGE_TENANT]) {
        expect(
          can(staff, 'manage', resource),
          `allowWrite=${allowWrite} ${resource.module}`,
        ).toEqual({
          allowed: false,
          reason: 'role_not_permitted',
        });
      }
    }
    expect(can(supportCtx(true), 'update', MANAGE_CONSENT)).toEqual({ allowed: true });
    expect(can(supportCtx(true, false), 'manage', MANAGE_CONSENT)).toEqual({
      allowed: false,
      reason: 'mfa_required',
    });
  });
});
