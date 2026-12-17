/** Unit tests for the central can() check: deny by default. */
import { randomUUID } from 'node:crypto';
import type { MembershipRole, PlatformRole, TenantStatus } from '@dpdp/database';
import { mintPlatformContext, mintTenantContext } from '@dpdp/database/internal';
import { describe, expect, it } from 'vitest';
import type { PlatformRequestContext, SessionInfo, TenantRequestContext } from '../src/context.js';
import { ACTIONS, MODULES, ROLE_GRANTS, can, canPlatform } from '../src/rbac.js';

const session = {} as SessionInfo;

function tenantCtx(
  role: MembershipRole,
  opts: {
    mfa?: boolean;
    status?: TenantStatus;
    entitlements?: string[];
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
    entitlements: new Set(opts.entitlements ?? MODULES.map((m) => `module.${m}`)),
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

  it('client admin needs MFA for everything', () => {
    expect(can(tenantCtx('CLIENT_ADMIN', { mfa: false }), 'read', { module: 'consent' })).toEqual({
      allowed: false,
      reason: 'mfa_required',
    });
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

  it('tenant status: closed denies all, suspended allows read/export and essential rights only', () => {
    expect(
      can(tenantCtx('CLIENT_ADMIN', { status: 'CLOSED' }), 'read', { module: 'consent' }),
    ).toEqual({ allowed: false, reason: 'tenant_closed' });
    const suspended = tenantCtx('PRIVACY_OFFICER', { status: 'SUSPENDED' });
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
    expect(can(ctx, 'read', { module: 'ropa' })).toEqual({ allowed: true });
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
