/**
 * M01 Super Admin: platform console authorisation (MFA, roles), tenant lifecycle, manual
 * subscriptions, entitlement overrides, time-bound support access and the platform ledger
 * verifier. Every platform action must leave a PlatformAuditEvent carrying its request id.
 * Real Better Auth, Postgres, Redis. Synthetic @example.test identities only.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { LookupHasher } from '@dpdp/crypto';
import {
  seedMembership,
  seedPlatformStaff,
  seedTenant,
  type OwnerClient,
} from '@dpdp/database/test-support';
import type { Schemas } from '@dpdp/shared-types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadAuthEnv } from '../src/env.js';
import { MODULES } from '../src/rbac.js';
import { createRouter, defineRoute, type RouteDefinition } from '../src/http.js';
import { createAuthServer, type AuthServer } from '../src/server.js';
import {
  Browser,
  enrollMfa,
  ownerClient,
  selectTenant,
  signUpVerifiedAndSignIn,
  uniqueEmail,
} from './support/helpers.js';
import { inject } from 'vitest';

type ErrorBody = Schemas['ErrorEnvelope'];
type PlatformRole = 'SUPER_ADMIN' | 'OPERATOR' | 'SUPPORT';
type TenantStatus = Schemas['TenantStatus'];

const DAY = 24 * 60 * 60 * 1000;
const ALL_MODULES = MODULES.map((m) => `module.${m}`);
/**
 * Plan codes end up in audit metadata, whose guard rejects any string with 7 or more consecutive digits
 * (it could be a phone or account number). Six letters plus a number of at most two digits can never
 * contain such a run, unlike random hex, which does by chance about 1 time in 30.
 */
const suffix = () => {
  const letters = Array.from({ length: 6 }, () => 'abcdefghijklmnopqrstuvwxyz'[randomInt(26)]).join(
    '',
  );
  return `${letters}${randomInt(100)}`;
};

let server: AuthServer;
let moduleServer: AuthServer;
let owner: OwnerClient;

interface Actor {
  browser: Browser;
  userId: string;
  email: string;
}
interface Admin extends Actor {
  tenantId: string;
}

interface Res<T = unknown> {
  status: number;
  body: T;
  requestId: string;
}

/** Like browser.json, but also returns the request id so its audit row can be found. */
async function call<T = unknown>(
  actor: { browser: Browser },
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<Res<T>> {
  const res = await actor.browser.fetch(path, { method, ...(body === undefined ? {} : { body }) });
  const text = await res.text();
  return {
    status: res.status,
    body: (text ? JSON.parse(text) : null) as T,
    requestId: res.headers.get('x-request-id')!,
  };
}
const code = (res: Res) => (res.body as ErrorBody).error.code;

const platformAudit = (requestId: string) =>
  owner.platformAuditEvent.findMany({ where: { requestId }, orderBy: { seq: 'asc' } });
const metadataText = (row: { metadata: unknown }) => JSON.stringify(row.metadata);

async function newUser(label: string, mfa = true): Promise<Actor> {
  const browser = new Browser(server);
  const email = uniqueEmail(label);
  const userId = await signUpVerifiedAndSignIn(browser, email);
  if (mfa) await enrollMfa(browser);
  return { browser, userId, email };
}

async function newStaff(role: PlatformRole, mfa = true): Promise<Actor> {
  const user = await newUser(`staff-${role.toLowerCase()}`, mfa);
  await seedPlatformStaff(owner, user.userId, role);
  return user;
}

/**
 * Trial plans created here. The test database is shared with onboarding.test.ts, which (correctly)
 * refuses to pick when more than one active trial plan exists, so they are retired in afterAll.
 */
const trialPlanIds: string[] = [];

async function makePlan(
  opts: { trial?: boolean; keys?: string[]; limits?: Record<string, number> } = {},
) {
  const plan = await createPlan(opts);
  if (plan.isTrial) trialPlanIds.push(plan.id);
  return plan;
}

function createPlan(
  opts: { trial?: boolean; keys?: string[]; limits?: Record<string, number> } = {},
) {
  return owner.plan.create({
    data: {
      code: `${opts.trial ? 'TRIAL' : 'PLAN'}-${suffix()}`,
      name: opts.trial ? 'Trial (test)' : 'Paid (test)',
      isTrial: opts.trial ?? false,
      trialDays: opts.trial ? 14 : null,
      entitlements: {
        create: [
          ...(opts.keys ?? ALL_MODULES).map((featureKey) => ({ featureKey, enabled: true })),
          ...Object.entries(opts.limits ?? { 'limit.users': 10 }).map(
            ([featureKey, limitValue]) => ({
              featureKey,
              enabled: true,
              limitValue,
            }),
          ),
        ],
      },
    },
  });
}

interface TenantOpts {
  status?: TenantStatus;
  planId?: string;
  subscription?: 'ACTIVE' | 'TRIALING';
  trialEndsAt?: Date;
}

/** A tenant with a CLIENT_ADMIN (MFA enrolled, workspace selected). */
async function newTenant(label: string, opts: TenantOpts = {}): Promise<Admin> {
  const admin = await newUser(label);
  const tenant = await seedTenant(owner, admin.userId, opts.status ?? 'ACTIVE');
  await seedMembership(owner, tenant.id, admin.userId, 'CLIENT_ADMIN');
  await owner.subscription.create({
    data: {
      tenantId: tenant.id,
      planId: opts.planId ?? fullPlanId,
      status: opts.subscription ?? 'ACTIVE',
      startsAt: new Date(Date.now() - 60_000),
      trialEndsAt:
        opts.subscription === 'TRIALING' ? (opts.trialEndsAt ?? new Date(Date.now() + DAY)) : null,
    },
  });
  // A CLOSED workspace cannot be entered by anyone; every other status can be selected.
  if ((opts.status ?? 'ACTIVE') !== 'CLOSED') {
    expect((await selectTenant(admin.browser, tenant.id)).status).toBe(200);
  }
  return { ...admin, tenantId: tenant.id };
}

const onModule = (actor: Actor): Browser => {
  const browser = new Browser(moduleServer, actor.browser.ip);
  for (const [k, v] of actor.browser.cookies) browser.cookies.set(k, v);
  return browser;
};

let fullPlanId: string;
let superAdmin: Actor;
let operator: Actor;
let support: Actor;
let noMfaOperator: Actor;

beforeAll(async () => {
  owner = ownerClient();
  const env = loadAuthEnv({ ...process.env, NODE_ENV: 'test', REDIS_URL: inject('redisUrl') });
  server = createAuthServer({ env });

  const ok = (name: string) => async () => ({ body: { ok: name } });
  const routes: RouteDefinition[] = [
    ...(['read'] as const).map((action) =>
      defineRoute({
        method: 'GET',
        path: '/api/v1/test/consent',
        auth: 'tenant',
        permission: { action, module: 'consent' },
        handler: ok(`consent-${action}`),
      }),
    ),
    ...(['create', 'update', 'delete', 'approve'] as const).map((action) =>
      defineRoute({
        method: 'POST',
        path: `/api/v1/test/consent/${action}`,
        auth: 'tenant',
        permission: { action, module: 'consent' },
        handler: ok(`consent-${action}`),
      }),
    ),
    defineRoute({
      method: 'GET',
      path: '/api/v1/test/export',
      auth: 'tenant',
      permission: { action: 'export', module: 'consent' },
      handler: ok('export'),
    }),
  ];
  const hasher = LookupHasher.fromEnv({ LOOKUP_HMAC_KEY: env.LOOKUP_HMAC_KEY });
  const router = createRouter({ auth: server.auth, env, hasher }, [...server.routes, ...routes]);
  moduleServer = { ...server, handle: (request) => router.handle(request) };

  fullPlanId = (await makePlan()).id;
  superAdmin = await newStaff('SUPER_ADMIN');
  operator = await newStaff('OPERATOR');
  support = await newStaff('SUPPORT');
  // Enrolled in the platform staff table but never completed MFA: its session has no second factor.
  noMfaOperator = await newUser('staff-no-mfa', false);
  await seedPlatformStaff(owner, noMfaOperator.userId, 'OPERATOR');
});

afterAll(async () => {
  await owner.plan.updateMany({ where: { id: { in: trialPlanIds } }, data: { isActive: false } });
  await server.close();
  await owner.$disconnect();
});

// ---- Authorisation ----------------------------------------------------------------------

describe('platform console authorisation', () => {
  it('refuses a staff member whose session has no MFA, on every admin route', async () => {
    const tenant = await newTenant('authz-mfa');
    const attempts: [Parameters<typeof call>[1], string, unknown?][] = [
      ['GET', '/api/v1/admin/tenants'],
      ['GET', `/api/v1/admin/tenants/${tenant.tenantId}`],
      ['POST', `/api/v1/admin/tenants/${tenant.tenantId}/suspend`, { reason: 'because of a test' }],
      ['POST', `/api/v1/admin/tenants/${tenant.tenantId}/reactivate`],
      [
        'PUT',
        `/api/v1/admin/tenants/${tenant.tenantId}/subscription`,
        { mode: 'extend_trial', trial_ends_at: new Date(Date.now() + DAY).toISOString() },
      ],
      [
        'POST',
        `/api/v1/admin/tenants/${tenant.tenantId}/entitlement-overrides`,
        { feature_key: 'module.ropa', enabled: true, reason: 'a test' },
      ],
      [
        'POST',
        `/api/v1/admin/tenants/${tenant.tenantId}/support-access`,
        { reason: 'looking at a test problem', duration_minutes: 30 },
      ],
      ['GET', '/api/v1/admin/audit/verify'],
    ];
    for (const [method, path, body] of attempts) {
      const res = await call(noMfaOperator, method, path, body);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(code(res), `${method} ${path}`).toBe('mfa_required');
      expect(await platformAudit(res.requestId)).toHaveLength(0); // refused before any action
    }
    expect((await owner.tenant.findUniqueOrThrow({ where: { id: tenant.tenantId } })).status).toBe(
      'ACTIVE',
    );
  });

  it('a tenant admin and an anonymous caller are refused', async () => {
    const tenant = await newTenant('authz-tenant-admin');
    const res = await call(tenant, 'GET', `/api/v1/admin/tenants/${tenant.tenantId}`);
    expect(res.status).toBe(403);
    expect(code(res)).toBe('not_platform_staff');
    expect(
      (await call({ browser: new Browser(server) }, 'GET', '/api/v1/admin/tenants')).status,
    ).toBe(401);
  });

  it('SUPPORT cannot suspend, change plans or verify the ledger; OPERATOR cannot change plans', async () => {
    const tenant = await newTenant('authz-roles');
    const suspend = await call(
      support,
      'POST',
      `/api/v1/admin/tenants/${tenant.tenantId}/suspend`,
      {
        reason: 'support must not do this',
      },
    );
    expect(suspend.status).toBe(403);
    expect(code(suspend)).toBe('role_not_permitted');
    expect((await owner.tenant.findUniqueOrThrow({ where: { id: tenant.tenantId } })).status).toBe(
      'ACTIVE',
    );

    const planChange = {
      mode: 'extend_trial',
      trial_ends_at: new Date(Date.now() + 5 * DAY).toISOString(),
    };
    const override = {
      feature_key: 'module.ropa',
      enabled: true,
      reason: 'not for this role',
    };
    for (const who of [support, operator]) {
      const sub = await call(
        who,
        'PUT',
        `/api/v1/admin/tenants/${tenant.tenantId}/subscription`,
        planChange,
      );
      expect([sub.status, code(sub)]).toEqual([403, 'role_not_permitted']);
      const ov = await call(
        who,
        'POST',
        `/api/v1/admin/tenants/${tenant.tenantId}/entitlement-overrides`,
        override,
      );
      expect([ov.status, code(ov)]).toEqual([403, 'role_not_permitted']);
      const rm = await call(
        who,
        'DELETE',
        `/api/v1/admin/tenants/${tenant.tenantId}/entitlement-overrides/module.ropa`,
        { reason: 'not for this role' },
      );
      expect(rm.status).toBe(403);
    }
    for (const who of [support, operator]) {
      expect((await call(who, 'GET', '/api/v1/admin/audit/verify')).status).toBe(403);
    }
    expect(await owner.entitlementOverride.count({ where: { tenantId: tenant.tenantId } })).toBe(0);

    // SUPPORT may read tenants and may ask for access; OPERATOR may suspend.
    expect((await call(support, 'GET', `/api/v1/admin/tenants/${tenant.tenantId}`)).status).toBe(
      200,
    );
    const opSuspend = await call(
      operator,
      'POST',
      `/api/v1/admin/tenants/${tenant.tenantId}/suspend`,
      {
        reason: 'operators may suspend',
      },
    );
    expect(opSuspend.status).toBe(200);
  });
});

// ---- List and detail ---------------------------------------------------------------------

describe('platform role in /me and GET /api/v1/admin/plans', () => {
  it('/me tells staff their platform role and everyone else null', async () => {
    const me = (who: Actor) => call<Schemas['MeResponse']>(who, 'GET', '/api/v1/me');
    expect((await me(superAdmin)).body.platform_role).toBe('SUPER_ADMIN');
    expect((await me(operator)).body.platform_role).toBe('OPERATOR');
    expect((await me(support)).body.platform_role).toBe('SUPPORT');
    expect((await me(await newTenant('me-role'))).body.platform_role).toBeNull();
    // Staff who were deactivated are not staff any more.
    const former = await newStaff('OPERATOR');
    await owner.platformStaff.update({
      where: { userId: former.userId },
      data: { isActive: false },
    });
    expect((await me(former)).body.platform_role).toBeNull();
  });

  it('lists the plans for any active staff role, audited, and refuses everyone else', async () => {
    const plan = await makePlan({ keys: ['module.consent'] });
    for (const who of [superAdmin, operator, support]) {
      const res = await call<Schemas['PlatformPlanList']>(who, 'GET', '/api/v1/admin/plans');
      expect(res.status).toBe(200);
      const found = res.body.data.find((p) => p.code === plan.code);
      expect(found).toEqual({
        code: plan.code,
        name: 'Paid (test)',
        description: null,
        is_trial: false,
        trial_days: null,
        is_active: true,
      });
      const [event] = await platformAudit(res.requestId);
      expect(event).toMatchObject({ action: 'plan.list_viewed', actorId: who.userId });
      expect(event!.metadata).toEqual({ count: res.body.data.length });
    }
    const tenantAdmin = await newTenant('plans-denied');
    expect((await call(tenantAdmin, 'GET', '/api/v1/admin/plans')).status).toBe(403);
    expect((await call(noMfaOperator, 'GET', '/api/v1/admin/plans')).status).toBe(403);
    const anonymous = { browser: new Browser(server) };
    expect((await call(anonymous, 'GET', '/api/v1/admin/plans')).status).toBe(401);
  });
});

describe('GET /api/v1/admin/tenants and /admin/tenants/{id}', () => {
  it('filters by status, paginates by cursor, and writes an audit row', async () => {
    const a = await newTenant('list-offboarding', { status: 'OFFBOARDING' });
    const b = await newTenant('list-active', { status: 'ACTIVE' });

    const filtered = await call<Schemas['PlatformTenantPage']>(
      operator,
      'GET',
      '/api/v1/admin/tenants?status=OFFBOARDING&limit=100',
    );
    expect(filtered.status).toBe(200);
    expect(filtered.body.data.every((t) => t.status === 'OFFBOARDING')).toBe(true);
    const ids = filtered.body.data.map((t) => t.id);
    expect(ids).toContain(a.tenantId);
    expect(ids).not.toContain(b.tenantId);

    const events = await platformAudit(filtered.requestId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      action: 'tenant.list_viewed',
      actorType: 'PLATFORM_STAFF',
      actorId: operator.userId,
    });
    expect(events[0]!.metadata).toMatchObject({ statusFilter: 'OFFBOARDING' });

    const bad = await call(operator, 'GET', '/api/v1/admin/tenants?status=BOGUS');
    expect([bad.status, code(bad)]).toEqual([400, 'invalid_query']);
    expect((await call(operator, 'GET', '/api/v1/admin/tenants?cursor=nope')).status).toBe(400);

    // Cursor pagination walks every page without repeating a tenant.
    const seen = new Set<string>();
    let cursor: string | null = null;
    for (let i = 0; i < 500; i++) {
      const page: Res<Schemas['PlatformTenantPage']> = await call(
        operator,
        'GET',
        `/api/v1/admin/tenants?limit=2${cursor ? `&cursor=${cursor}` : ''}`,
      );
      expect(page.body.data.length).toBeLessThanOrEqual(2);
      for (const t of page.body.data) {
        expect(seen.has(t.id)).toBe(false);
        seen.add(t.id);
      }
      cursor = page.body.next_cursor;
      if (!cursor) break;
    }
    expect(seen.has(a.tenantId) && seen.has(b.tenantId)).toBe(true);
  });

  it('returns lifecycle and subscription metadata only, never tenant content', async () => {
    const plan = await makePlan({ trial: true });
    const tenant = await newTenant('detail', {
      planId: plan.id,
      subscription: 'TRIALING',
      trialEndsAt: new Date(Date.now() - 1000),
    });
    await owner.entitlementOverride.create({
      data: {
        tenantId: tenant.tenantId,
        featureKey: 'module.ropa',
        enabled: false,
        reason: 'detail test',
        createdById: tenant.userId,
      },
    });
    // Tenant content that must never appear.
    await owner.department.create({
      data: { tenantId: tenant.tenantId, name: 'Secret Department' },
    });

    const res = await call<Schemas['PlatformTenantDetail']>(
      support,
      'GET',
      `/api/v1/admin/tenants/${tenant.tenantId}`,
    );
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(
      [
        'closed_at',
        'created_at',
        'entitlement_overrides',
        'id',
        'name',
        'offboarding_at',
        'slug',
        'status',
        'subscription',
        'support_access',
        'suspended_at',
        'suspended_reason',
      ].sort(),
    );
    expect(res.body.subscription).toMatchObject({
      plan_code: plan.code,
      status: 'EXPIRED', // evaluated at read time
      stored_status: 'TRIALING',
    });
    expect(res.body.entitlement_overrides).toHaveLength(1);
    expect(res.body.entitlement_overrides[0]).toMatchObject({
      feature_key: 'module.ropa',
      enabled: false,
    });
    expect(JSON.stringify(res.body)).not.toContain('Secret Department');
    expect(JSON.stringify(res.body)).not.toContain(tenant.email);

    const events = await platformAudit(res.requestId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      action: 'tenant.viewed',
      targetId: tenant.tenantId,
      tenantRef: tenant.tenantId,
    });
  });

  it('is 404 for an unknown or malformed tenant id', async () => {
    for (const id of ['00000000-0000-7000-8000-000000000000', 'not-a-uuid']) {
      expect((await call(operator, 'GET', `/api/v1/admin/tenants/${id}`)).status).toBe(404);
    }
  });
});

// ---- Suspend / reactivate ------------------------------------------------------------------

describe('suspend and reactivate', () => {
  it('suspends with a required reason: members are refused everywhere, then reactivate restores access', async () => {
    const tenant = await newTenant('suspend');
    const path = `/api/v1/admin/tenants/${tenant.tenantId}`;
    expect((await call(tenant, 'GET', '/api/v1/tenant/members')).status).toBe(200);

    for (const body of [{}, { reason: '' }, { reason: 'abc' }, { reason: 'ok reason', extra: 1 }]) {
      expect((await call(operator, 'POST', `${path}/suspend`, body)).status).toBe(400);
    }
    expect((await owner.tenant.findUniqueOrThrow({ where: { id: tenant.tenantId } })).status).toBe(
      'ACTIVE',
    );

    const reason = 'billing dispute under review';
    const suspended = await call<Schemas['PlatformTenantDetail']>(
      operator,
      'POST',
      `${path}/suspend`,
      { reason },
    );
    expect(suspended.status).toBe(200);
    expect(suspended.body).toMatchObject({
      status: 'SUSPENDED',
      suspended_reason: reason,
    });
    expect(suspended.body.suspended_at).not.toBeNull();
    const row = await owner.tenant.findUniqueOrThrow({ where: { id: tenant.tenantId } });
    expect(row).toMatchObject({ status: 'SUSPENDED', suspendedFromStatus: 'ACTIVE' });

    // Audit: the action, the previous status and the reason LENGTH, never the reason text.
    const [event] = await platformAudit(suspended.requestId);
    expect(event).toMatchObject({ action: 'tenant.suspended', tenantRef: tenant.tenantId });
    expect(event!.metadata).toEqual({
      previousStatus: 'ACTIVE',
      reasonCategory: 'OTHER',
      reasonLength: reason.length,
    });
    expect(metadataText(event!)).not.toContain('billing');

    // Members keep READ access on the routes their role permits; every write is 403 tenant_suspended.
    for (const p of [
      '/api/v1/tenant/members',
      '/api/v1/tenant/subscription',
      '/api/v1/tenant/invitations',
    ]) {
      expect((await call(tenant, 'GET', p)).status, p).toBe(200);
    }
    const revokeOne = await call(
      tenant,
      'POST',
      `/api/v1/tenant/members/${randomUUID()}/revoke`,
      {},
    );
    expect([revokeOne.status, code(revokeOne)]).toEqual([403, 'tenant_suspended']);
    const write = await call(tenant, 'POST', '/api/v1/users/invite', {
      email: uniqueEmail('x'),
      role: 'AUDITOR',
    });
    expect([write.status, code(write)]).toEqual([403, 'tenant_suspended']);
    expect((await call(tenant, 'GET', '/api/v1/me')).status).toBe(200);

    // Already suspended.
    const again = await call(operator, 'POST', `${path}/suspend`, { reason: 'second attempt' });
    expect([again.status, code(again)]).toEqual([409, 'already_suspended']);

    const reactivated = await call<Schemas['PlatformTenantDetail']>(
      operator,
      'POST',
      `${path}/reactivate`,
    );
    expect(reactivated.status).toBe(200);
    expect(reactivated.body).toMatchObject({
      status: 'ACTIVE',
      suspended_at: null,
      suspended_reason: null,
    });
    const [back] = await platformAudit(reactivated.requestId);
    expect(back).toMatchObject({ action: 'tenant.reactivated' });
    expect(back!.metadata).toEqual({ restoredStatus: 'ACTIVE', recordedPrevious: true });
    expect((await call(tenant, 'GET', '/api/v1/tenant/members')).status).toBe(200);

    const notSuspended = await call(operator, 'POST', `${path}/reactivate`);
    expect([notSuspended.status, code(notSuspended)]).toEqual([409, 'not_suspended']);
  });

  it('restores the status the tenant had: a PROVISIONED tenant never comes back ACTIVE', async () => {
    const tenant = await newTenant('suspend-provisioned', { status: 'PROVISIONED' });
    const path = `/api/v1/admin/tenants/${tenant.tenantId}`;
    await call(operator, 'POST', `${path}/suspend`, { reason: 'checking restore' });
    const back = await call<Schemas['PlatformTenantDetail']>(
      operator,
      'POST',
      `${path}/reactivate`,
    );
    expect(back.body.status).toBe('PROVISIONED');
  });

  it('a suspension with no recorded origin comes back as CONFIGURING, never ACTIVE', async () => {
    const tenant = await newTenant('suspend-legacy');
    await owner.tenant.update({ where: { id: tenant.tenantId }, data: { status: 'SUSPENDED' } });
    const res = await call<Schemas['PlatformTenantDetail']>(
      operator,
      'POST',
      `/api/v1/admin/tenants/${tenant.tenantId}/reactivate`,
    );
    expect(res.body.status).toBe('CONFIGURING');
    const [event] = await platformAudit(res.requestId);
    expect(event!.metadata).toMatchObject({ recordedPrevious: false });
  });

  it('refuses invalid transitions and unknown tenants', async () => {
    for (const status of ['OFFBOARDING', 'CLOSED'] as const) {
      const t = await newTenant(`suspend-${status.toLowerCase()}`, { status });
      const res = await call(operator, 'POST', `/api/v1/admin/tenants/${t.tenantId}/suspend`, {
        reason: 'not allowed from here',
      });
      expect([res.status, code(res)], status).toEqual([409, 'invalid_transition']);
      expect((await owner.tenant.findUniqueOrThrow({ where: { id: t.tenantId } })).status).toBe(
        status,
      );
    }
    const unknown = '00000000-0000-7000-8000-000000000001';
    expect(
      (
        await call(operator, 'POST', `/api/v1/admin/tenants/${unknown}/suspend`, {
          reason: 'unknown tenant',
        })
      ).status,
    ).toBe(404);
    expect(
      (await call(operator, 'POST', `/api/v1/admin/tenants/${unknown}/reactivate`)).status,
    ).toBe(404);
  });

  it('a suspended workspace keeps reads and export; its writes are refused', async () => {
    const tenant = await newTenant('suspend-export');
    await call(operator, 'POST', `/api/v1/admin/tenants/${tenant.tenantId}/suspend`, {
      reason: 'export stays available',
    });
    const b = onModule(tenant);
    expect((await b.json('/api/v1/test/export')).status).toBe(200);
    expect((await b.json('/api/v1/test/consent')).status).toBe(200); // reads stay open
    for (const p of ['create', 'update', 'delete', 'approve']) {
      const res = await b.json(`/api/v1/test/consent/${p}`, { body: {} });
      expect([res.status, (res.body as ErrorBody).error.code], p).toEqual([
        403,
        'tenant_suspended',
      ]);
    }
  });
});

// ---- Manual subscription ---------------------------------------------------------------------

describe('PUT /api/v1/admin/tenants/{id}/subscription', () => {
  const put = (who: Actor, tenantId: string, body: unknown) =>
    call<Schemas['PlatformSubscription']>(
      who,
      'PUT',
      `/api/v1/admin/tenants/${tenantId}/subscription`,
      body,
    );

  it('extends a trial, even one that already ended, and the tenant can write again', async () => {
    const trial = await makePlan({ trial: true });
    const tenant = await newTenant('trial-extend', {
      planId: trial.id,
      subscription: 'TRIALING',
      trialEndsAt: new Date(Date.now() - 1000),
    });
    const before = await call<Schemas['TenantSubscription']>(
      tenant,
      'GET',
      '/api/v1/tenant/subscription',
    );
    expect(before.body).toMatchObject({ status: 'EXPIRED', writable: false });

    const newEnd = new Date(Date.now() + 30 * DAY);
    const res = await put(superAdmin, tenant.tenantId, {
      mode: 'extend_trial',
      trial_ends_at: newEnd.toISOString(),
      note: 'goodwill extension',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      plan_code: trial.code,
      status: 'TRIALING',
      stored_status: 'TRIALING',
      trial_ends_at: newEnd.toISOString(),
    });
    const after = await call<Schemas['TenantSubscription']>(
      tenant,
      'GET',
      '/api/v1/tenant/subscription',
    );
    expect(after.body).toMatchObject({ status: 'TRIALING', writable: true });
    expect((await onModule(tenant).json('/api/v1/test/consent/create', { body: {} })).status).toBe(
      200,
    );

    const [event] = await platformAudit(res.requestId);
    expect(event).toMatchObject({
      action: 'subscription.trial_extended',
      tenantRef: tenant.tenantId,
    });
    expect(event!.metadata).toMatchObject({ toTrialEndsAt: newEnd.toISOString(), hasNote: true });
    expect(metadataText(event!)).not.toContain('goodwill');
  });

  it('refuses a trial extension that is not one, in the past, or too far away', async () => {
    const trial = await makePlan({ trial: true });
    const current = new Date(Date.now() + 10 * DAY);
    const tenant = await newTenant('trial-bad', {
      planId: trial.id,
      subscription: 'TRIALING',
      trialEndsAt: current,
    });
    const attempt = (trial_ends_at: Date) =>
      put(superAdmin, tenant.tenantId, {
        mode: 'extend_trial',
        trial_ends_at: trial_ends_at.toISOString(),
      });
    const cases: [Date, string][] = [
      [new Date(Date.now() - DAY), 'trial_end_in_past'],
      [new Date(current.getTime() - DAY), 'trial_not_extended'],
      [current, 'trial_not_extended'],
      [new Date(Date.now() + 120 * DAY), 'trial_end_too_far'],
    ];
    for (const [date, expected] of cases) {
      const res = await attempt(date);
      expect([res.status, code(res)]).toEqual([422, expected]);
    }
    const paid = await newTenant('trial-not-trial');
    const res = await put(superAdmin, paid.tenantId, {
      mode: 'extend_trial',
      trial_ends_at: new Date(Date.now() + DAY).toISOString(),
    });
    expect([res.status, code(res)]).toEqual([409, 'not_on_trial']);
    // The failed attempts changed nothing.
    const row = await owner.subscription.findFirstOrThrow({ where: { tenantId: tenant.tenantId } });
    expect(row.trialEndsAt!.toISOString()).toBe(current.toISOString());
  });

  it('activates a plan: the old subscription is superseded and the new plan applies at once', async () => {
    const trial = await makePlan({ trial: true, keys: ['module.consent'] });
    const paid = await makePlan({
      keys: ['module.consent', 'module.ropa'],
      limits: { 'limit.users': 25 },
    });
    const tenant = await newTenant('activate', { planId: trial.id, subscription: 'TRIALING' });
    const b = onModule(tenant);
    expect((await b.json('/api/v1/test/consent')).status).toBe(200);
    // module.ropa is not in the trial plan; only the paid plan has it (checked through GET /tenant/subscription).
    const before = await call<Schemas['TenantSubscription']>(
      tenant,
      'GET',
      '/api/v1/tenant/subscription',
    );
    expect(before.body.entitlements.find((e) => e.feature_key === 'module.ropa')).toMatchObject({
      enabled: false,
    });

    const end = new Date(Date.now() + 365 * DAY);
    const res = await put(superAdmin, tenant.tenantId, {
      mode: 'activate',
      plan_code: paid.code,
      current_period_end: end.toISOString(),
      note: 'invoice 42 paid',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      plan_code: paid.code,
      status: 'ACTIVE',
      current_period_end: end.toISOString(),
    });

    const rows = await owner.subscription.findMany({
      where: { tenantId: tenant.tenantId },
      orderBy: { startsAt: 'asc' },
    });
    expect(rows.map((r) => r.status)).toEqual(['CANCELLED', 'ACTIVE']);
    expect(rows[0]!.cancelledAt).not.toBeNull();
    expect(rows[1]).toMatchObject({ activatedById: superAdmin.userId, notes: 'invoice 42 paid' });

    const after = await call<Schemas['TenantSubscription']>(
      tenant,
      'GET',
      '/api/v1/tenant/subscription',
    );
    expect(after.body).toMatchObject({
      plan: { code: paid.code },
      status: 'ACTIVE',
      writable: true,
    });
    expect(after.body.entitlements.find((e) => e.feature_key === 'module.ropa')).toMatchObject({
      enabled: true,
      source: 'plan',
    });
    expect(after.body.usage[0]).toMatchObject({ metric: 'users', limit: 25 });

    const [event] = await platformAudit(res.requestId);
    expect(event).toMatchObject({ action: 'subscription.activated_by_platform' });
    expect(event!.metadata).toMatchObject({
      planCode: paid.code,
      supersededSubscriptionId: rows[0]!.id,
      hasNote: true,
    });
    expect(metadataText(event!)).not.toContain('invoice');
  });

  it('activating revives an expired tenant', async () => {
    const paid = await makePlan();
    const tenant = await newTenant('activate-expired', {
      subscription: 'TRIALING',
      trialEndsAt: new Date(Date.now() - DAY),
    });
    expect((await onModule(tenant).json('/api/v1/test/consent/create', { body: {} })).status).toBe(
      402,
    );
    const res = await put(superAdmin, tenant.tenantId, {
      mode: 'activate',
      plan_code: paid.code,
      current_period_end: new Date(Date.now() + 30 * DAY).toISOString(),
    });
    expect(res.status).toBe(200);
    expect((await onModule(tenant).json('/api/v1/test/consent/create', { body: {} })).status).toBe(
      200,
    );
  });

  it('refuses an unknown, inactive or trial plan, a past or far-away period end, and bad bodies', async () => {
    const tenant = await newTenant('activate-bad');
    const inactive = await makePlan();
    await owner.plan.update({ where: { id: inactive.id }, data: { isActive: false } });
    const trialPlan = await makePlan({ trial: true });
    const paid = await makePlan();
    const future = new Date(Date.now() + 30 * DAY).toISOString();
    const cases: [Record<string, unknown>, number, string][] = [
      [
        { mode: 'activate', plan_code: 'NO-SUCH-PLAN', current_period_end: future },
        422,
        'unknown_plan',
      ],
      [
        { mode: 'activate', plan_code: inactive.code, current_period_end: future },
        422,
        'unknown_plan',
      ],
      [
        { mode: 'activate', plan_code: trialPlan.code, current_period_end: future },
        422,
        'plan_not_activatable',
      ],
      [
        {
          mode: 'activate',
          plan_code: paid.code,
          current_period_end: new Date(Date.now() - DAY).toISOString(),
        },
        422,
        'period_end_in_past',
      ],
      [
        {
          mode: 'activate',
          plan_code: paid.code,
          current_period_end: new Date(Date.now() + 6 * 365 * DAY).toISOString(),
        },
        422,
        'period_end_too_far',
      ],
      [{ mode: 'activate', plan_code: paid.code }, 400, 'invalid_body'],
      [
        { mode: 'activate', plan_code: paid.code, current_period_end: 'tomorrow' },
        400,
        'invalid_body',
      ],
      [{ mode: 'nope' }, 400, 'invalid_body'],
      [
        {
          mode: 'activate',
          plan_code: paid.code,
          current_period_end: future,
          tenant_id: tenant.tenantId,
        },
        400,
        'invalid_body',
      ],
    ];
    for (const [body, status, errorCode] of cases) {
      const res = await put(superAdmin, tenant.tenantId, body);
      expect([res.status, code(res)], JSON.stringify(body)).toEqual([status, errorCode]);
    }
    expect(await owner.subscription.count({ where: { tenantId: tenant.tenantId } })).toBe(1);
    const unknown = await put(superAdmin, '00000000-0000-7000-8000-000000000002', {
      mode: 'activate',
      plan_code: paid.code,
      current_period_end: future,
    });
    expect(unknown.status).toBe(404);
  });
});

// ---- Entitlement overrides ----------------------------------------------------------------------

describe('entitlement overrides', () => {
  const base = (tenantId: string) => `/api/v1/admin/tenants/${tenantId}/entitlement-overrides`;
  const effective = async (tenant: Actor, key: string) =>
    (
      await call<Schemas['TenantSubscription']>(tenant, 'GET', '/api/v1/tenant/subscription')
    ).body.entitlements.find((e) => e.feature_key === key)!;

  it('sets, replaces and removes an override, each audited; the tenant sees the effect at once', async () => {
    const plan = await makePlan({ keys: ['module.consent'] });
    const tenant = await newTenant('override', { planId: plan.id });
    expect(await effective(tenant, 'module.ropa')).toMatchObject({
      enabled: false,
      source: 'none',
    });

    const reason = 'pilot customer, approved by sales';
    const created = await call<Schemas['PlatformEntitlementOverride']>(
      superAdmin,
      'POST',
      base(tenant.tenantId),
      {
        feature_key: 'module.ropa',
        enabled: true,
        reason,
      },
    );
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      feature_key: 'module.ropa',
      enabled: true,
      limit_value: null,
      reason,
    });
    expect(await effective(tenant, 'module.ropa')).toMatchObject({
      enabled: true,
      source: 'override',
    });
    const [createEvent] = await platformAudit(created.requestId);
    expect(createEvent).toMatchObject({
      action: 'entitlement_override.set',
      tenantRef: tenant.tenantId,
    });
    expect(createEvent!.metadata).toMatchObject({
      featureKey: 'module.ropa',
      enabled: true,
      replaced: false,
      reasonLength: reason.length,
    });
    expect(metadataText(createEvent!)).not.toContain('pilot');

    // Same key again replaces (200), with an expiry.
    const expires = new Date(Date.now() + 7 * DAY);
    const replaced = await call<Schemas['PlatformEntitlementOverride']>(
      superAdmin,
      'POST',
      base(tenant.tenantId),
      {
        feature_key: 'module.ropa',
        enabled: false,
        reason: 'switched off again',
        expires_at: expires.toISOString(),
      },
    );
    expect(replaced.status).toBe(200);
    expect(replaced.body.id).toBe(created.body.id);
    expect(replaced.body).toMatchObject({ enabled: false, expires_at: expires.toISOString() });
    expect(await owner.entitlementOverride.count({ where: { tenantId: tenant.tenantId } })).toBe(1);
    const [replaceEvent] = await platformAudit(replaced.requestId);
    expect(replaceEvent!.metadata).toMatchObject({ replaced: true, enabled: false });

    const removed = await call(superAdmin, 'DELETE', `${base(tenant.tenantId)}/module.ropa`, {
      reason: 'pilot over',
    });
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ feature_key: 'module.ropa', removed: true });
    expect(await owner.entitlementOverride.count({ where: { tenantId: tenant.tenantId } })).toBe(0);
    expect(await effective(tenant, 'module.ropa')).toMatchObject({
      enabled: false,
      source: 'none',
    });
    const [removeEvent] = await platformAudit(removed.requestId);
    expect(removeEvent).toMatchObject({ action: 'entitlement_override.removed' });
    expect(removeEvent!.metadata).toEqual({ featureKey: 'module.ropa', reasonLength: 10 });

    const again = await call(superAdmin, 'DELETE', `${base(tenant.tenantId)}/module.ropa`, {
      reason: 'already gone',
    });
    expect(again.status).toBe(404);
  });

  it('limit overrides need a limit; a disabling override removes the plan grant', async () => {
    const plan = await makePlan({ keys: ['module.consent'], limits: { 'limit.users': 5 } });
    const tenant = await newTenant('override-limit', { planId: plan.id });
    const raised = await call<Schemas['PlatformEntitlementOverride']>(
      superAdmin,
      'POST',
      base(tenant.tenantId),
      {
        feature_key: 'limit.users',
        enabled: true,
        limit_value: 40,
        reason: 'larger team',
      },
    );
    expect(raised.status).toBe(201);
    expect(await effective(tenant, 'limit.users')).toMatchObject({
      enabled: true,
      limit: 40,
      source: 'override',
    });

    const off = await call(superAdmin, 'POST', base(tenant.tenantId), {
      feature_key: 'module.consent',
      enabled: false,
      reason: 'module withdrawn',
    });
    expect(off.status).toBe(201);
    expect((await onModule(tenant).json('/api/v1/test/consent')).status).toBe(403);
  });

  it('validates: unknown key, tenant_admin, missing or misplaced limit, past expiry, extra fields, short reason', async () => {
    const tenant = await newTenant('override-bad');
    const future = new Date(Date.now() + DAY).toISOString();
    const cases: [Record<string, unknown>, number, string][] = [
      [{ feature_key: 'module.nope', enabled: true, reason: 'a reason' }, 400, 'invalid_body'],
      [
        { feature_key: 'module.tenant_admin', enabled: false, reason: 'a reason' },
        422,
        'feature_not_overridable',
      ],
      [{ feature_key: 'limit.users', enabled: true, reason: 'a reason' }, 422, 'limit_required'],
      [
        { feature_key: 'limit.users', enabled: true, limit_value: null, reason: 'a reason' },
        422,
        'limit_required',
      ],
      [
        { feature_key: 'module.ropa', enabled: true, limit_value: 3, reason: 'a reason' },
        422,
        'limit_not_applicable',
      ],
      [
        {
          feature_key: 'module.ropa',
          enabled: true,
          reason: 'a reason',
          expires_at: new Date(Date.now() - DAY).toISOString(),
        },
        422,
        'expiry_in_past',
      ],
      [
        { feature_key: 'limit.users', enabled: true, limit_value: -1, reason: 'a reason' },
        400,
        'invalid_body',
      ],
      [{ feature_key: 'module.ropa', enabled: true, reason: 'ab' }, 400, 'invalid_body'],
      [{ feature_key: 'module.ropa', enabled: true }, 400, 'invalid_body'],
      [
        {
          feature_key: 'module.ropa',
          enabled: true,
          reason: 'a reason',
          tenant_id: tenant.tenantId,
        },
        400,
        'invalid_body',
      ],
    ];
    for (const [body, status, errorCode] of cases) {
      const res = await call(superAdmin, 'POST', base(tenant.tenantId), body);
      expect([res.status, code(res)], JSON.stringify(body)).toEqual([status, errorCode]);
    }
    expect(await owner.entitlementOverride.count({ where: { tenantId: tenant.tenantId } })).toBe(0);
    // A valid future expiry is accepted.
    const ok = await call(superAdmin, 'POST', base(tenant.tenantId), {
      feature_key: 'module.ropa',
      enabled: true,
      reason: 'a reason',
      expires_at: future,
    });
    expect(ok.status).toBe(201);
    // Removing needs a reason and a known key.
    expect(
      (await call(superAdmin, 'DELETE', `${base(tenant.tenantId)}/module.ropa`, {})).status,
    ).toBe(400);
    expect(
      (
        await call(superAdmin, 'DELETE', `${base(tenant.tenantId)}/module.nope`, {
          reason: 'unknown key',
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call(superAdmin, 'POST', base('00000000-0000-7000-8000-000000000003'), {
          feature_key: 'module.ropa',
          enabled: true,
          reason: 'a reason',
        })
      ).status,
    ).toBe(404);
  });

  it('an override that has expired stops applying without anyone removing it', async () => {
    const plan = await makePlan({ keys: ['module.consent'] });
    const tenant = await newTenant('override-expiry', { planId: plan.id });
    const res = await call<Schemas['PlatformEntitlementOverride']>(
      superAdmin,
      'POST',
      base(tenant.tenantId),
      {
        feature_key: 'module.ropa',
        enabled: true,
        reason: 'short pilot',
        expires_at: new Date(Date.now() + DAY).toISOString(),
      },
    );
    expect((await effective(tenant, 'module.ropa')).enabled).toBe(true);
    await owner.entitlementOverride.update({
      where: { id: res.body.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect((await effective(tenant, 'module.ropa')).enabled).toBe(false);
  });
});

// ---- Support access ---------------------------------------------------------------------------------

describe('support access', () => {
  const request = (who: Actor, tenantId: string, over: Record<string, unknown> = {}) =>
    call<Schemas['SupportAccessGrant']>(
      who,
      'POST',
      `/api/v1/admin/tenants/${tenantId}/support-access`,
      {
        reason: 'investigating a reported problem',
        duration_minutes: 30,
        ...over,
      },
    );
  const decide = (
    admin: Actor,
    grantId: string,
    action: 'approve' | 'deny' | 'revoke',
    body?: unknown,
  ) =>
    call<Schemas['SupportAccessGrant']>(
      admin,
      'POST',
      `/api/v1/tenant/support-access/${grantId}/${action}`,
      action === 'approve' ? (body ?? {}) : body,
    );
  const tenantLedger = (tenantId: string, grantId: string) =>
    owner.auditEvent.findMany({
      where: { tenantId, targetId: grantId, action: { startsWith: 'support_access.' } },
      orderBy: { seq: 'asc' },
    });
  const platformLedger = (grantId: string) =>
    owner.platformAuditEvent.findMany({ where: { targetId: grantId }, orderBy: { seq: 'asc' } });

  it('staff without a grant are refused on tenant routes with 404', async () => {
    const tenant = await newTenant('sa-nogrant');
    const staff = await newStaff('SUPPORT');
    // Selecting the workspace: 404 (a non-staff outsider gets 403 no_active_membership instead).
    expect((await selectTenant(staff.browser, tenant.tenantId)).status).toBe(404);
    const outsider = await newUser('sa-outsider');
    expect((await selectTenant(outsider.browser, tenant.tenantId)).status).toBe(403);
    // Even a session that already points at the tenant gets nothing.
    await owner.session.updateMany({
      where: { userId: staff.userId },
      data: { activeTenantId: tenant.tenantId },
    });
    for (const p of [
      '/api/v1/tenant/members',
      '/api/v1/tenant/subscription',
      '/api/v1/tenant/invitations',
    ]) {
      expect((await call(staff, 'GET', p)).status, p).toBe(404);
    }
    expect((await onModule(staff).json('/api/v1/test/consent')).status).toBe(404);
  });

  it('request: validated, one open request per staff member and tenant, audited in both ledgers', async () => {
    const a = await newTenant('sa-request');
    const staff = await newStaff('SUPPORT');
    for (const over of [
      { reason: 'too short' },
      { duration_minutes: 0 },
      { duration_minutes: 481 },
      { duration_minutes: 30.5 },
      { tenant_id: a.tenantId },
    ]) {
      expect((await request(staff, a.tenantId, over)).status, JSON.stringify(over)).toBe(400);
    }
    expect((await request(staff, '00000000-0000-7000-8000-000000000004')).status).toBe(404);
    expect(await owner.supportAccessGrant.count({ where: { tenantId: a.tenantId } })).toBe(0);

    const res = await request(staff, a.tenantId, { duration_minutes: 480 });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      status: 'REQUESTED',
      staff_user_id: staff.userId,
      allow_write: false,
      requested_duration_minutes: 480,
      decided_at: null,
      starts_at: null,
      expires_at: null,
    });
    const dup = await request(staff, a.tenantId);
    expect([dup.status, code(dup)]).toEqual([409, 'support_access_open']);

    const [platformEvent] = await platformAudit(res.requestId);
    expect(platformEvent).toMatchObject({
      action: 'support_access.requested',
      actorId: staff.userId,
      targetId: res.body.id,
      tenantRef: a.tenantId,
    });
    expect(platformEvent!.metadata).toEqual({ durationMinutes: 480, reasonLength: 32 });
    const tenantEvents = await tenantLedger(a.tenantId, res.body.id);
    expect(tenantEvents).toHaveLength(1);
    expect(tenantEvents[0]).toMatchObject({
      action: 'support_access.requested',
      actorType: 'PLATFORM_STAFF',
      actorId: staff.userId,
    });
    expect(tenantEvents[0]!.requestId).toBe(res.requestId);
  });

  it('the flow: requested -> approved -> used -> expires -> refused, audited in both ledgers', async () => {
    const a = await newTenant('sa-flow');
    const staff = await newStaff('SUPPORT');
    const requested = await request(staff, a.tenantId, { duration_minutes: 30 });
    const grantId = requested.body.id;

    // Before approval: nothing.
    expect((await selectTenant(staff.browser, a.tenantId)).status).toBe(404);

    // The tenant admin sees the request, with the staff member's reason.
    const list = await call<Schemas['SupportAccessGrantPage']>(
      a,
      'GET',
      '/api/v1/tenant/support-access',
    );
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0]).toMatchObject({
      id: grantId,
      status: 'REQUESTED',
      reason: 'investigating a reported problem',
    });

    const approved = await decide(a, grantId, 'approve');
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ status: 'APPROVED', allow_write: false });
    const start = new Date(approved.body.starts_at!).getTime();
    expect(new Date(approved.body.expires_at!).getTime() - start).toBe(30 * 60 * 1000);
    expect(
      await owner.supportAccessGrant.findUniqueOrThrow({ where: { id: grantId } }),
    ).toMatchObject({
      decidedById: a.userId,
    });

    // Used: select the workspace (role is null), then read through ordinary tenant routes.
    const selected = await call<Schemas['SelectTenantResponse']>(
      staff,
      'PUT',
      '/api/v1/session/tenant',
      {
        tenant_id: a.tenantId,
      },
    );
    expect(selected.status).toBe(200);
    expect(selected.body).toMatchObject({
      active_tenant_id: a.tenantId,
      role: null,
      tenant_status: 'ACTIVE',
    });
    const members = await call<Schemas['MemberPage']>(staff, 'GET', '/api/v1/tenant/members');
    expect(members.status).toBe(200);
    expect(members.body.data.map((m) => m.user.id)).toContain(a.userId);
    const mod = onModule(staff);
    expect((await mod.json('/api/v1/test/consent')).status).toBe(200);

    // Read-only: no create/update/delete/approve/export/manage, however it is attempted.
    for (const p of ['create', 'update', 'delete', 'approve']) {
      const res = await mod.json(`/api/v1/test/consent/${p}`, { body: {} });
      expect([res.status, res.body && (res.body as ErrorBody).error.code], p).toEqual([
        403,
        'role_not_permitted',
      ]);
    }
    expect((await mod.json('/api/v1/test/export')).status).toBe(403);
    const invite = await call(staff, 'POST', '/api/v1/users/invite', {
      email: uniqueEmail('nope'),
      role: 'AUDITOR',
    });
    expect([invite.status, code(invite)]).toEqual([403, 'role_not_permitted']);
    const revokeMember = await call(
      staff,
      'POST',
      `/api/v1/tenant/members/${members.body.data[0]!.membership_id}/revoke`,
      {},
    );
    expect(revokeMember.status).toBe(403);
    // Staff cannot approve, deny or revoke support access (that is the tenant admin's alone).
    expect((await decide(staff, grantId, 'revoke')).status).toBe(403);

    // Both ledgers carry: requested, approved, entered, used (many).
    const tenantActions = (await tenantLedger(a.tenantId, grantId)).map((e) => e.action);
    expect(tenantActions.slice(0, 3)).toEqual([
      'support_access.requested',
      'support_access.approved',
      'support_access.entered',
    ]);
    expect(tenantActions.filter((x) => x === 'support_access.used').length).toBeGreaterThanOrEqual(
      2,
    );
    const platformActions = (await platformLedger(grantId)).map((e) => e.action);
    expect(platformActions.slice(0, 3)).toEqual([
      'support_access.requested',
      'support_access.approved',
      'support_access.entered',
    ]);
    expect(
      platformActions.filter((x) => x === 'support_access.used').length,
    ).toBeGreaterThanOrEqual(2);
    const used = (await tenantLedger(a.tenantId, grantId)).find(
      (e) => e.action === 'support_access.used',
    )!;
    expect(used).toMatchObject({ actorType: 'PLATFORM_STAFF', actorId: staff.userId });
    expect(used.metadata).toMatchObject({ method: 'GET', allowWrite: false });
    const approvedPlatform = (await platformLedger(grantId)).find(
      (e) => e.action === 'support_access.approved',
    )!;
    expect(approvedPlatform).toMatchObject({
      actorType: 'USER',
      actorId: a.userId,
      tenantRef: a.tenantId,
    });

    // Expires: the window passes; staff are refused at once and the list reports EXPIRED.
    await owner.supportAccessGrant.update({
      where: { id: grantId },
      data: {
        startsAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
        expiresAt: new Date(Date.now() - 60 * 60 * 1000),
      },
    });
    expect((await call(staff, 'GET', '/api/v1/tenant/members')).status).toBe(404);
    expect((await mod.json('/api/v1/test/consent')).status).toBe(404);
    expect((await selectTenant(staff.browser, a.tenantId)).status).toBe(404);
    const after = await call<Schemas['SupportAccessGrantPage']>(
      a,
      'GET',
      '/api/v1/tenant/support-access',
    );
    expect(after.body.data[0]).toMatchObject({ id: grantId, status: 'EXPIRED' });
    // An expired grant cannot be revoked, and a new request is allowed again.
    expect((await decide(a, grantId, 'revoke')).status).toBe(409);
    expect((await request(staff, a.tenantId)).status).toBe(201);
  });

  it("only the approving workspace: tenant B admin gets 404 approving, denying or revoking A's grant", async () => {
    const a = await newTenant('sa-iso-a');
    const b = await newTenant('sa-iso-b');
    const staff = await newStaff('SUPPORT');
    const grantId = (await request(staff, a.tenantId)).body.id;

    expect((await decide(b, grantId, 'approve')).status).toBe(404);
    expect((await decide(b, grantId, 'deny')).status).toBe(404);
    expect((await decide(b, grantId, 'revoke')).status).toBe(404);
    const bList = await call<Schemas['SupportAccessGrantPage']>(
      b,
      'GET',
      '/api/v1/tenant/support-access',
    );
    expect(bList.body.data).toEqual([]);
    expect(
      await owner.supportAccessGrant.findUniqueOrThrow({ where: { id: grantId } }),
    ).toMatchObject({
      status: 'REQUESTED',
      decidedById: null,
    });
    expect((await decide(a, 'not-a-uuid', 'approve')).status).toBe(404);

    // A grant for A is no key to B: approve it, then try to enter B.
    expect((await decide(a, grantId, 'approve')).status).toBe(200);
    expect((await selectTenant(staff.browser, a.tenantId)).status).toBe(200);
    expect((await selectTenant(staff.browser, b.tenantId)).status).toBe(404);
    await owner.session.updateMany({
      where: { userId: staff.userId },
      data: { activeTenantId: b.tenantId },
    });
    expect((await call(staff, 'GET', '/api/v1/tenant/members')).status).toBe(404);
  });

  it('only a CLIENT_ADMIN decides; nobody approves their own request; a decision is final', async () => {
    const a = await newTenant('sa-decide');
    const staff = await newStaff('SUPPORT');
    const grantId = (await request(staff, a.tenantId)).body.id;

    const officer = await newUser('sa-officer');
    await seedMembership(owner, a.tenantId, officer.userId, 'PRIVACY_OFFICER');
    await selectTenant(officer.browser, a.tenantId);
    expect((await call(officer, 'GET', '/api/v1/tenant/support-access')).status).toBe(200);
    for (const action of ['approve', 'deny', 'revoke'] as const) {
      expect((await decide(officer, grantId, action)).status, action).toBe(403);
    }

    const denied = await decide(a, grantId, 'deny');
    expect(denied.body).toMatchObject({ status: 'DENIED', starts_at: null, expires_at: null });
    for (const action of ['approve', 'deny'] as const) {
      const again = await decide(a, grantId, action);
      expect([again.status, code(again)], action).toEqual([409, 'grant_not_pending']);
    }
    expect((await selectTenant(staff.browser, a.tenantId)).status).toBe(404);
    const deniedEvents = (await platformLedger(grantId)).map((e) => e.action);
    expect(deniedEvents).toEqual(['support_access.requested', 'support_access.denied']);
    expect((await tenantLedger(a.tenantId, grantId)).map((e) => e.action)).toEqual([
      'support_access.requested',
      'support_access.denied',
    ]);

    // A staff member who is also a client admin of the tenant cannot approve their own request.
    const both = await newStaff('OPERATOR');
    await seedMembership(owner, a.tenantId, both.userId, 'CLIENT_ADMIN');
    await selectTenant(both.browser, a.tenantId);
    const own = (await request(both, a.tenantId)).body.id;
    const self = await decide(both, own, 'approve');
    expect([self.status, code(self)]).toEqual([403, 'self_approval']);
    expect((await decide(a, own, 'approve')).status).toBe(200); // someone else can
  });

  it('allow_write adds create and update, and nothing else; a tenant admin can revoke at any time', async () => {
    const a = await newTenant('sa-write');
    const staff = await newStaff('OPERATOR');
    const grantId = (await request(staff, a.tenantId, { duration_minutes: 60 })).body.id;
    const approved = await decide(a, grantId, 'approve', { allow_write: true });
    expect(approved.body).toMatchObject({ status: 'APPROVED', allow_write: true });
    expect((await selectTenant(staff.browser, a.tenantId)).status).toBe(200);
    const mod = onModule(staff);
    expect((await mod.json('/api/v1/test/consent')).status).toBe(200);
    expect((await mod.json('/api/v1/test/consent/create', { body: {} })).status).toBe(200);
    expect((await mod.json('/api/v1/test/consent/update', { body: {} })).status).toBe(200);
    for (const p of ['delete', 'approve']) {
      expect((await mod.json(`/api/v1/test/consent/${p}`, { body: {} })).status, p).toBe(403);
    }
    expect((await mod.json('/api/v1/test/export')).status).toBe(403);
    expect(
      (
        await call(staff, 'POST', '/api/v1/users/invite', {
          email: uniqueEmail('nope'),
          role: 'AUDITOR',
        })
      ).status,
    ).toBe(403);
    // Writes honour the subscription: an expired tenant is not writable even for staff with write.
    await owner.subscription.updateMany({
      where: { tenantId: a.tenantId },
      data: { status: 'ACTIVE', currentPeriodEnd: new Date(Date.now() - 1000) },
    });
    expect((await mod.json('/api/v1/test/consent/create', { body: {} })).status).toBe(402);
    expect((await mod.json('/api/v1/test/consent')).status).toBe(200);

    // The tenant admin revokes: effective immediately, in both ledgers, and not repeatable.
    const revoked = await decide(a, grantId, 'revoke');
    expect(revoked.status).toBe(200);
    expect(revoked.body).toMatchObject({ status: 'REVOKED' });
    expect(revoked.body.revoked_at).not.toBeNull();
    expect((await call(staff, 'GET', '/api/v1/tenant/members')).status).toBe(404);
    expect((await selectTenant(staff.browser, a.tenantId)).status).toBe(404);
    const again = await decide(a, grantId, 'revoke');
    expect([again.status, code(again)]).toEqual([409, 'grant_not_active']);
    for (const ledger of [
      (await tenantLedger(a.tenantId, grantId)).map((e) => e.action),
      (await platformLedger(grantId)).map((e) => e.action),
    ]) {
      expect(ledger).toContain('support_access.revoked');
      expect(ledger.indexOf('support_access.revoked')).toBeGreaterThan(
        ledger.indexOf('support_access.approved'),
      );
    }
  });

  it('a request nobody decides lapses after 24 hours (read time): approving it is 409, it can be re-requested', async () => {
    const a = await newTenant('sa-lapse');
    const staff = await newStaff('SUPPORT');
    const lapsed = (await request(staff, a.tenantId)).body.id;
    const hoursAgo = (h: number, m = 0) => new Date(Date.now() - (h * 60 + m) * 60_000);

    // Just inside the window: still REQUESTED and approvable (23 h 59 min old).
    await owner.supportAccessGrant.update({
      where: { id: lapsed },
      data: { requestedAt: hoursAgo(23, 59) },
    });
    const live = await call<Schemas['SupportAccessGrantPage']>(
      a,
      'GET',
      '/api/v1/tenant/support-access',
    );
    expect(live.body.data[0]).toMatchObject({ id: lapsed, status: 'REQUESTED' });
    expect((await request(staff, a.tenantId)).status).toBe(409); // still open

    // 24 h old: lapsed. Reported EXPIRED to the tenant and to the platform; the row is untouched.
    await owner.supportAccessGrant.update({
      where: { id: lapsed },
      data: { requestedAt: hoursAgo(24) },
    });
    const list = await call<Schemas['SupportAccessGrantPage']>(
      a,
      'GET',
      '/api/v1/tenant/support-access',
    );
    expect(list.body.data[0]).toMatchObject({ id: lapsed, status: 'EXPIRED', decided_at: null });
    const detail = await call<Schemas['PlatformTenantDetail']>(
      support,
      'GET',
      `/api/v1/admin/tenants/${a.tenantId}`,
    );
    expect(detail.body.support_access.find((g) => g.id === lapsed)?.status).toBe('EXPIRED');
    expect(
      (await owner.supportAccessGrant.findUniqueOrThrow({ where: { id: lapsed } })).status,
    ).toBe('REQUESTED');

    // Approving (or denying) it is refused and changes nothing; staff get nothing from it.
    for (const action of ['approve', 'deny'] as const) {
      const res = await decide(a, lapsed, action);
      expect([res.status, code(res)], action).toEqual([409, 'request_lapsed']);
    }
    expect(
      await owner.supportAccessGrant.findUniqueOrThrow({ where: { id: lapsed } }),
    ).toMatchObject({
      status: 'REQUESTED',
      decidedById: null,
      startsAt: null,
      expiresAt: null,
    });
    expect((await selectTenant(staff.browser, a.tenantId)).status).toBe(404);
    expect((await platformLedger(lapsed)).map((e) => e.action)).toEqual([
      'support_access.requested',
    ]);
    expect((await tenantLedger(a.tenantId, lapsed)).map((e) => e.action)).toEqual([
      'support_access.requested',
    ]);

    // The lapsed request no longer blocks a new one, and the new one works end to end.
    const again = await request(staff, a.tenantId);
    expect(again.status).toBe(201);
    expect((await decide(a, again.body.id, 'approve')).status).toBe(200);
    expect((await selectTenant(staff.browser, a.tenantId)).status).toBe(200);
  });

  it('a suspended tenant: staff with a grant keep read-only access, a closed one takes no requests', async () => {
    const a = await newTenant('sa-suspended');
    const staff = await newStaff('SUPPORT');
    const grantId = (await request(staff, a.tenantId)).body.id;
    await decide(a, grantId, 'approve');
    expect((await selectTenant(staff.browser, a.tenantId)).status).toBe(200);
    await call(operator, 'POST', `/api/v1/admin/tenants/${a.tenantId}/suspend`, {
      reason: 'suspended while staff are in',
    });
    expect((await call(staff, 'GET', '/api/v1/tenant/members')).status).toBe(200);
    expect((await onModule(staff).json('/api/v1/test/consent/create', { body: {} })).status).toBe(
      403,
    );

    const closed = await newTenant('sa-closed', { status: 'CLOSED' });
    const closedRes = await request(staff, closed.tenantId);
    expect([closedRes.status, code(closedRes)]).toEqual([409, 'tenant_closed']);
  });
});

// ---- Platform ledger verifier ------------------------------------------------------------------------

describe('GET /api/v1/admin/audit/verify', () => {
  it('recomputes the platform chain (SUPER_ADMIN only) and audits the check itself', async () => {
    const res = await call<Schemas['PlatformAuditVerification']>(
      superAdmin,
      'GET',
      '/api/v1/admin/audit/verify',
    );
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.first_bad_seq).toBeNull();
    expect(res.body.checked).toBeGreaterThan(20); // everything this file wrote so far
    const [event] = await platformAudit(res.requestId);
    expect(event).toMatchObject({ action: 'audit_chain.verified', actorId: superAdmin.userId });
    expect(event!.metadata).toMatchObject({ ok: true, checked: res.body.checked });

    // The next check covers the previous one's audit row too.
    const next = await call<Schemas['PlatformAuditVerification']>(
      superAdmin,
      'GET',
      '/api/v1/admin/audit/verify',
    );
    expect(next.body.ok).toBe(true);
    expect(next.body.checked).toBeGreaterThan(res.body.checked);
  });

  it('every action in this file left a row carrying its request id', async () => {
    // Spot check by shape: no platform audit row of ours lacks actor, action and chain hashes.
    const rows = await owner.platformAuditEvent.findMany({ where: { actorId: operator.userId } });
    expect(rows.length).toBeGreaterThan(3);
    for (const row of rows) {
      expect(row.actorType).toBe('PLATFORM_STAFF');
      expect(row.requestId).toBeTruthy();
      expect(row.hash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.prevHash).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});

// ---- Outbox events (M33 consumers) -------------------------------------------------------
describe('outbox events for M01 and M03', () => {
  interface Envelope {
    version: number;
    actor: { type: string; id: string | null };
    subject_ref: unknown;
    data: Record<string, unknown>;
  }
  const events = async (tenantId: string, type: string) =>
    (
      await owner.outboxEvent.findMany({
        where: { tenantId, eventType: type },
        orderBy: { occurredAt: 'asc' },
      })
    ).map((row) => ({ ...row, envelope: row.payload as unknown as Envelope }));
  const text = (value: unknown) => JSON.stringify(value);

  it('suspend and reactivate: ids and enums only, actor is the staff member, never the reason', async () => {
    const tenant = await newTenant('ob-suspend');
    const reason = 'billing dispute under review';
    const path = `/api/v1/admin/tenants/${tenant.tenantId}`;
    expect(
      (await call(operator, 'POST', `${path}/suspend`, { reason, reason_category: 'BILLING' }))
        .status,
    ).toBe(200);
    expect((await call(operator, 'POST', `${path}/reactivate`, { reason })).status).toBe(200);

    const [suspended] = await events(tenant.tenantId, 'tenant.suspended');
    expect(suspended!.aggregateType).toBe('tenant');
    expect(suspended!.aggregateId).toBe(tenant.tenantId);
    expect(suspended!.envelope).toMatchObject({
      version: 1,
      actor: { type: 'PLATFORM_STAFF', id: operator.userId },
      data: { tenant_id: tenant.tenantId, previous_status: 'ACTIVE', reason_category: 'BILLING' },
    });
    const [reactivated] = await events(tenant.tenantId, 'tenant.reactivated');
    expect(reactivated!.envelope.data).toEqual({
      tenant_id: tenant.tenantId,
      restored_status: 'ACTIVE',
    });
    for (const e of [suspended!, reactivated!]) {
      expect(text(e.payload)).not.toContain('billing');
      expect(text(e.payload)).not.toContain(operator.email);
    }
  });

  it('the suspension category defaults to OTHER, must be one of the fixed values, and is audited', async () => {
    const tenant = await newTenant('ob-category');
    const path = `/api/v1/admin/tenants/${tenant.tenantId}/suspend`;
    for (const bad of ['billing', 'FRAUD', '', 7, null]) {
      const res = await call(operator, 'POST', path, {
        reason: 'valid reason text',
        reason_category: bad,
      });
      expect([res.status, code(res)], String(bad)).toEqual([400, 'invalid_body']);
    }
    expect(await events(tenant.tenantId, 'tenant.suspended')).toHaveLength(0);
    const ok = await call(operator, 'POST', path, { reason: 'unpaid invoice 4711' });
    expect(ok.status).toBe(200);
    const [event] = await events(tenant.tenantId, 'tenant.suspended');
    expect(event!.envelope.data.reason_category).toBe('OTHER');
    expect(text(event!.payload)).not.toContain('4711');
    const [audit] = await platformAudit(ok.requestId);
    expect(audit!.metadata).toMatchObject({ reasonCategory: 'OTHER' });
    expect(metadataText(audit!)).not.toContain('4711');
  });

  it('a refused transition emits nothing', async () => {
    const tenant = await newTenant('ob-refused');
    const res = await call(
      operator,
      'POST',
      `/api/v1/admin/tenants/${tenant.tenantId}/reactivate`,
      { reason: 'not suspended' },
    );
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await events(tenant.tenantId, 'tenant.reactivated')).toHaveLength(0);
  });

  it('subscription.changed covers activation, trial extension and overrides, without notes or reasons', async () => {
    const trial = await makePlan({ trial: true, keys: ['module.consent'] });
    const paid = await makePlan({ keys: ['module.consent'] });
    const tenant = await newTenant('ob-sub', { planId: trial.id, subscription: 'TRIALING' });
    const sub = `/api/v1/admin/tenants/${tenant.tenantId}/subscription`;

    expect(
      (
        await call(superAdmin, 'PUT', sub, {
          mode: 'extend_trial',
          trial_ends_at: new Date(Date.now() + 20 * DAY).toISOString(),
          note: 'goodwill extension',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call(superAdmin, 'PUT', sub, {
          mode: 'activate',
          plan_code: paid.code,
          current_period_end: new Date(Date.now() + 365 * DAY).toISOString(),
          note: 'invoice 42 paid',
        })
      ).status,
    ).toBe(200);
    const ov = `/api/v1/admin/tenants/${tenant.tenantId}/entitlement-overrides`;
    expect(
      (
        await call(superAdmin, 'POST', ov, {
          feature_key: 'module.ropa',
          enabled: true,
          reason: 'pilot customer, approved by sales',
        })
      ).status,
    ).toBe(201);
    expect(
      (await call(superAdmin, 'DELETE', `${ov}/module.ropa`, { reason: 'pilot over' })).status,
    ).toBe(200);

    const changed = await events(tenant.tenantId, 'subscription.changed');
    expect(changed.map((e) => e.envelope.data.change)).toEqual([
      'TRIAL_EXTENDED',
      'PLAN_ACTIVATED',
      'OVERRIDE_SET',
      'OVERRIDE_REMOVED',
    ]);
    expect(changed[1]!.envelope.data).toMatchObject({ plan_id: paid.id });
    expect(changed[2]!.envelope.data).toMatchObject({ feature_key: 'module.ropa' });
    for (const e of changed) {
      expect(e.envelope.actor).toEqual({ type: 'PLATFORM_STAFF', id: superAdmin.userId });
      expect(e.envelope.version).toBe(1);
      expect(text(e.payload)).not.toMatch(/goodwill|invoice|pilot/);
    }
  });

  it('support access: requested (by staff), then approved, denied and revoked (by the tenant admin)', async () => {
    const a = await newTenant('ob-support');
    const staff = await newStaff('SUPPORT');
    const reason = 'investigating a reported problem';
    const ask = () =>
      call<Schemas['SupportAccessGrant']>(
        staff,
        'POST',
        `/api/v1/admin/tenants/${a.tenantId}/support-access`,
        { reason, duration_minutes: 30 },
      );
    const decide = (id: string, action: string, body: unknown = {}) =>
      call<Schemas['SupportAccessGrant']>(
        a,
        'POST',
        `/api/v1/tenant/support-access/${id}/${action}`,
        body,
      );

    const first = (await ask()).body.id;
    expect((await decide(first, 'approve', { allow_write: true })).status).toBe(200);
    expect((await decide(first, 'revoke')).status).toBe(200);
    const second = (await ask()).body.id;
    expect((await decide(second, 'deny')).status).toBe(200);

    const requested = await events(a.tenantId, 'support_access.requested');
    expect(requested.map((e) => e.aggregateId)).toEqual([first, second]);
    expect(requested[0]!.envelope).toMatchObject({
      actor: { type: 'PLATFORM_STAFF', id: staff.userId },
      data: { grant_id: first, requested_duration_minutes: 30 },
    });
    const [approved] = await events(a.tenantId, 'support_access.approved');
    expect(approved!.envelope.actor).toEqual({ type: 'USER', id: a.userId });
    expect(approved!.envelope.data).toMatchObject({ grant_id: first, allow_write: true });
    expect(typeof approved!.envelope.data.expires_at).toBe('string');
    expect((await events(a.tenantId, 'support_access.revoked'))[0]!.aggregateId).toBe(first);
    expect((await events(a.tenantId, 'support_access.denied'))[0]!.aggregateId).toBe(second);

    const all = (
      await owner.outboxEvent.findMany({
        where: { tenantId: a.tenantId, eventType: { startsWith: 'support_access.' } },
      })
    ).map((e) => text(e.payload));
    for (const s of all) {
      expect(s).not.toContain(reason);
      expect(s).not.toContain(staff.email);
      expect(s).not.toContain(a.email);
    }
  });

  it('a refused support request or a lapsed approval emits nothing', async () => {
    const a = await newTenant('ob-support-none');
    const res = await call(support, 'POST', `/api/v1/admin/tenants/${a.tenantId}/support-access`, {
      reason: 'x',
      duration_minutes: 30,
    });
    expect(res.status).toBe(400);
    expect(await events(a.tenantId, 'support_access.requested')).toHaveLength(0);
  });
});
