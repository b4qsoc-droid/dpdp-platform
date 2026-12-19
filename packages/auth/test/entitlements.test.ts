/**
 * M03 subscriptions and entitlements, enforced on the server:
 *   - effective value = active override, else the current plan's entitlement, else denied;
 *   - a tenant route for module X needs module.X (403 entitlement_required), tenant_admin is exempt;
 *   - an expired subscription keeps reads and tenant administration but refuses every other
 *     create / update / delete / approve with 402 subscription_expired; Data Principal routes never;
 *   - limit.users caps ACTIVE memberships + pending invitations on invite and accept;
 *   - GET /api/v1/tenant/subscription reports it.
 * Real Better Auth, Postgres, Redis. Synthetic @example.test identities only.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { LookupHasher } from '@dpdp/crypto';
import { computeBilling } from '@dpdp/database';
import { mintTenantContext } from '@dpdp/database/internal';
import { seedMembership, seedTenant, type OwnerClient } from '@dpdp/database/test-support';
import type { Schemas } from '@dpdp/shared-types';
import { afterAll, beforeAll, describe, expect, it, inject } from 'vitest';
import type {
  ApiKeyRequestContext,
  SessionInfo,
  SiteKeyRequestContext,
  TenantRequestContext,
} from '../src/context.js';
import {
  FEATURE_KEYS,
  effectiveEntitlement,
  isFeatureKey,
  limitOf,
  requireEntitlement,
} from '../src/entitlements.js';
import { loadAuthEnv } from '../src/env.js';
import { HttpError } from '../src/errors.js';
import { createRouter, defineRoute, type RouteDefinition } from '../src/http.js';
import { MODULES, can, type Action } from '../src/rbac.js';
import { SmtpMailer, type MailMessage, type Mailer } from '../src/mailer.js';
import { createAuthServer, type AuthServer } from '../src/server.js';
import { testBilling } from './support/billing.js';
import {
  Browser,
  enrollMfa,
  ownerClient,
  selectTenant,
  signUpVerifiedAndSignIn,
  uniqueEmail,
} from './support/helpers.js';

type ErrorBody = Schemas['ErrorEnvelope'];
const code = (res: { body: unknown }) => (res.body as ErrorBody).error.code;

const DAY = 24 * 60 * 60 * 1000;
const ALL_MODULES = MODULES.map((m) => `module.${m}`);

// ---- Pure: the effective value ---------------------------------------------------------------

describe('effective entitlement value', () => {
  const now = new Date();

  it('an active override beats the plan, in both directions', () => {
    const billing = testBilling(['module.consent', 'module.ropa'], {
      overrides: [
        { featureKey: 'module.ropa', enabled: false, limitValue: null, expiresAt: null },
        { featureKey: 'module.vendors', enabled: true, limitValue: null, expiresAt: null },
      ],
    });
    expect(effectiveEntitlement({ billing }, 'module.consent')).toMatchObject({ source: 'plan' });
    expect(effectiveEntitlement({ billing }, 'module.ropa')).toBeNull(); // plan grants, override denies
    expect(effectiveEntitlement({ billing }, 'module.vendors')).toMatchObject({
      enabled: true,
      source: 'override',
    }); // plan lacks it, override grants
    expect(effectiveEntitlement({ billing }, 'module.risk')).toBeNull(); // neither: denied by default
  });

  it('an expired override is ignored; a future one applies', () => {
    const billing = testBilling(['module.consent'], {
      overrides: [
        {
          featureKey: 'module.ropa',
          enabled: true,
          limitValue: null,
          expiresAt: new Date(now.getTime() - 1000),
        },
        {
          featureKey: 'module.vendors',
          enabled: true,
          limitValue: null,
          expiresAt: new Date(now.getTime() + DAY),
        },
        {
          featureKey: 'module.consent',
          enabled: false,
          limitValue: null,
          expiresAt: new Date(now.getTime() - 1000),
        },
      ],
      now,
    });
    expect(effectiveEntitlement({ billing }, 'module.ropa')).toBeNull();
    expect(effectiveEntitlement({ billing }, 'module.vendors')).not.toBeNull();
    // The expired DISABLING override no longer hides the plan's grant.
    expect(effectiveEntitlement({ billing }, 'module.consent')).not.toBeNull();
  });

  it('with no subscription only overrides can grant; nothing else', () => {
    const none = testBilling([], {
      noSubscription: true,
      overrides: [{ featureKey: 'module.ropa', enabled: true, limitValue: null, expiresAt: null }],
    });
    expect(none.subscription).toBeNull();
    expect(none.writable).toBe(false);
    expect(effectiveEntitlement({ billing: none }, 'module.ropa')).not.toBeNull();
    expect(effectiveEntitlement({ billing: none }, 'module.consent')).toBeNull();
  });

  it('module.tenant_admin is always granted; unknown keys and absent limits are denied', () => {
    const empty = testBilling([], { noSubscription: true });
    expect(effectiveEntitlement({ billing: empty }, 'module.tenant_admin')).not.toBeNull();
    expect(effectiveEntitlement({ billing: empty }, 'module.nope' as never)).toBeNull();
    expect(isFeatureKey('module.nope')).toBe(false);
    expect(FEATURE_KEYS).toEqual([...ALL_MODULES, 'limit.users', 'limit.applications']);
    // A limit that was never set is 0, not unlimited.
    expect(limitOf({ billing: empty }, 'limit.users')).toBe(0);
    const capped = testBilling([], { limits: { 'limit.users': 7 } });
    expect(limitOf({ billing: capped }, 'limit.users')).toBe(7);
    expect(limitOf({ billing: capped }, 'limit.applications')).toBe(0);
  });

  it('requireEntitlement throws 403 entitlement_required, and returns the value when granted', () => {
    const billing = testBilling(['module.consent']);
    expect(requireEntitlement({ billing }, 'module.consent')).toMatchObject({ enabled: true });
    try {
      requireEntitlement({ billing }, 'module.ropa');
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(HttpError);
      expect(error).toMatchObject({ status: 403, code: 'entitlement_required' });
    }
  });

  it('subscription status is evaluated at read time', () => {
    const past = new Date(now.getTime() - 1000);
    const future = new Date(now.getTime() + DAY);
    const s = (over: Parameters<typeof testBilling>[1]) =>
      testBilling(['module.consent'], { now, ...over }).subscription!.status;
    expect(s({ status: 'TRIALING', trialEndsAt: future })).toBe('TRIALING');
    expect(s({ status: 'TRIALING', trialEndsAt: past })).toBe('EXPIRED');
    expect(s({ status: 'TRIALING', trialEndsAt: null })).toBe('EXPIRED'); // no end date: deny by default
    expect(s({ status: 'ACTIVE', currentPeriodEnd: future })).toBe('ACTIVE');
    expect(s({ status: 'ACTIVE', currentPeriodEnd: past })).toBe('EXPIRED');
    expect(s({ status: 'ACTIVE', currentPeriodEnd: null })).toBe('ACTIVE');
    expect(s({ status: 'SUSPENDED' })).toBe('SUSPENDED');
    // An expired tenant keeps its plan's entitlements (read access) but is not writable.
    const expired = testBilling(['module.consent'], { status: 'TRIALING', trialEndsAt: past, now });
    expect(expired.writable).toBe(false);
    expect(effectiveEntitlement({ billing: expired }, 'module.consent')).not.toBeNull();
    expect(computeBilling({ subscription: null, overrides: [] }, now).subscription).toBeNull();
  });
});

// ---- can(): subscription, status and credential kinds ------------------------------------------

const session = {} as SessionInfo;
const tenantId = randomUUID();
const userId = randomUUID();
const dbCtx = mintTenantContext({
  tenantId,
  userId,
  actorType: 'USER',
  actorId: userId,
  source: 'session',
  requestId: 'r',
  ipHash: null,
  userAgentHash: null,
});

function tenantCtx(
  billing: TenantRequestContext['billing'],
  over: Partial<TenantRequestContext> = {},
): TenantRequestContext {
  return {
    kind: 'tenant',
    requestId: 'r',
    session,
    db: dbCtx,
    tenantId,
    userId,
    membershipId: randomUUID(),
    role: 'CLIENT_ADMIN',
    scopes: [],
    tenantStatus: 'ACTIVE',
    billing,
    support: null,
    mfa: true,
    ...over,
  };
}

const expiredBilling = () =>
  testBilling(ALL_MODULES, { status: 'TRIALING', trialEndsAt: new Date(Date.now() - 1000) });

describe('can(): an expired subscription', () => {
  const WRITES: Action[] = ['create', 'update', 'delete', 'approve', 'manage'];

  it('keeps reads and exports, refuses every other change with subscription_expired', () => {
    const ctx = tenantCtx(expiredBilling());
    for (const module of ['ropa', 'vendors', 'risk', 'compliance'] as const) {
      expect(can(ctx, 'read', { module })).toEqual({ allowed: true });
      expect(can(ctx, 'export', { module })).toEqual({ allowed: true });
      for (const action of WRITES) {
        const decision = can(ctx, action, { module });
        // `delete` is a role question on some modules; the subscription answer is the same wherever the role allows.
        expect(decision, `${module}:${action}`).toEqual({
          allowed: false,
          reason: 'subscription_expired',
        });
      }
    }
  });

  it('keeps tenant administration (people, support access) and Data Principal rights', () => {
    const ctx = tenantCtx(expiredBilling());
    for (const action of WRITES) {
      expect(can(ctx, action, { module: 'tenant_admin' }), action).toEqual({ allowed: true });
    }
    expect(can(ctx, 'create', { module: 'consent', essentialRights: true })).toEqual({
      allowed: true,
    });
    expect(can(ctx, 'update', { module: 'privacy_requests', essentialRights: true })).toEqual({
      allowed: true,
    });
  });

  it('a tenant with no subscription at all is treated the same (deny by default)', () => {
    const ctx = tenantCtx(testBilling(ALL_MODULES, { noSubscription: true }));
    // No subscription => no plan entitlements either, so the module is refused first.
    expect(can(ctx, 'read', { module: 'ropa' })).toEqual({
      allowed: false,
      reason: 'module_not_entitled',
    });
    const withOverride = tenantCtx(
      testBilling([], {
        noSubscription: true,
        overrides: [
          { featureKey: 'module.ropa', enabled: true, limitValue: null, expiresAt: null },
        ],
      }),
    );
    expect(can(withOverride, 'read', { module: 'ropa' })).toEqual({ allowed: true });
    expect(can(withOverride, 'create', { module: 'ropa' })).toEqual({
      allowed: false,
      reason: 'subscription_expired',
    });
  });

  it('answers role and entitlement questions before the subscription', () => {
    // An AUDITOR cannot create anything: that is the answer, not a billing one.
    const auditor = tenantCtx(expiredBilling(), { role: 'AUDITOR' });
    expect(can(auditor, 'create', { module: 'ropa' })).toEqual({
      allowed: false,
      reason: 'role_not_permitted',
    });
    // A module the plan lacks is refused as not entitled even when the subscription is also expired.
    const lacking = tenantCtx(
      testBilling(['module.consent'], {
        status: 'TRIALING',
        trialEndsAt: new Date(Date.now() - 1),
      }),
    );
    expect(can(lacking, 'create', { module: 'ropa' })).toEqual({
      allowed: false,
      reason: 'module_not_entitled',
    });
  });

  it('writable states: TRIALING and ACTIVE (and only those) allow changes', () => {
    for (const status of ['TRIALING', 'ACTIVE'] as const) {
      const ctx = tenantCtx(testBilling(ALL_MODULES, { status }));
      expect(can(ctx, 'create', { module: 'ropa' }), status).toEqual({ allowed: true });
    }
    for (const status of ['EXPIRED', 'SUSPENDED', 'CANCELLED'] as const) {
      const ctx = tenantCtx(testBilling(ALL_MODULES, { status }));
      expect(can(ctx, 'create', { module: 'ropa' }), status).toMatchObject({
        reason: 'subscription_expired',
      });
    }
  });
});

describe('can(): a suspended workspace', () => {
  it('keeps reads and exports, refuses every write, and keeps Data Principal rights open', () => {
    const ctx = tenantCtx(testBilling(ALL_MODULES), { tenantStatus: 'SUSPENDED' });
    for (const module of ['ropa', 'tenant_admin'] as const) {
      expect(can(ctx, 'read', { module }), module).toEqual({ allowed: true });
    }
    for (const action of ['create', 'update', 'delete', 'approve', 'manage'] as const) {
      expect(can(ctx, action, { module: 'ropa' }), action).toEqual({
        allowed: false,
        reason: 'tenant_suspended',
      });
      expect(can(ctx, action, { module: 'tenant_admin' }), action).toEqual({
        allowed: false,
        reason: 'tenant_suspended',
      });
    }
    expect(can(ctx, 'export', { module: 'ropa' })).toEqual({ allowed: true });
    expect(can(ctx, 'create', { module: 'consent', essentialRights: true })).toEqual({
      allowed: true,
    });
    expect(can(ctx, 'update', { module: 'privacy_requests', essentialRights: true })).toEqual({
      allowed: true,
    });
  });

  it('offboarding keeps reads and exports; closed refuses everything', () => {
    const off = tenantCtx(testBilling(ALL_MODULES), { tenantStatus: 'OFFBOARDING' });
    expect(can(off, 'read', { module: 'ropa' })).toEqual({ allowed: true });
    expect(can(off, 'create', { module: 'ropa' })).toMatchObject({ reason: 'tenant_suspended' });
    const closed = tenantCtx(testBilling(ALL_MODULES), { tenantStatus: 'CLOSED' });
    expect(can(closed, 'read', { module: 'ropa', essentialRights: true })).toMatchObject({
      reason: 'tenant_closed',
    });
  });
});

describe('can(): API keys and site keys', () => {
  const apiKey = (billing: ApiKeyRequestContext['billing']): ApiKeyRequestContext => ({
    kind: 'api_key',
    requestId: 'r',
    db: dbCtx,
    tenantId,
    apiKeyId: randomUUID(),
    applicationId: null,
    scopes: new Set(['consent:read', 'consent:write', 'ropa:read']),
    tenantStatus: 'ACTIVE',
    billing,
  });
  const siteKey = (billing: SiteKeyRequestContext['billing']): SiteKeyRequestContext => ({
    kind: 'site_key',
    requestId: 'r',
    db: dbCtx,
    tenantId,
    applicationId: randomUUID(),
    origin: 'https://shop.example.test',
    tenantStatus: 'ACTIVE',
    billing,
  });

  it('an API key needs the module entitlement, and its changes stop when the subscription expires', () => {
    expect(can(apiKey(testBilling(['module.consent'])), 'create', { module: 'consent' })).toEqual({
      allowed: true,
    });
    expect(can(apiKey(testBilling(['module.consent'])), 'read', { module: 'ropa' })).toEqual({
      allowed: false,
      reason: 'module_not_entitled',
    });
    const expired = apiKey(
      testBilling(['module.consent'], {
        status: 'TRIALING',
        trialEndsAt: new Date(Date.now() - 1),
      }),
    );
    expect(can(expired, 'read', { module: 'consent' })).toEqual({ allowed: true });
    expect(can(expired, 'create', { module: 'consent' })).toEqual({
      allowed: false,
      reason: 'subscription_expired',
    });
  });

  it('a site key still records consent after expiry (Data Principal), but not without the module', () => {
    const expired = siteKey(
      testBilling(['module.consent', 'module.notices'], {
        status: 'TRIALING',
        trialEndsAt: new Date(Date.now() - 1),
      }),
    );
    expect(can(expired, 'create', { module: 'consent' })).toEqual({ allowed: true });
    expect(can(expired, 'read', { module: 'notices' })).toEqual({ allowed: true });
    expect(can(siteKey(testBilling(['module.notices'])), 'create', { module: 'consent' })).toEqual({
      allowed: false,
      reason: 'module_not_entitled',
    });
  });
});

// ---- The seed grants what rbac.ts defines -------------------------------------------------------

describe('placeholder seed', () => {
  it('has a plan entitlement for every module in rbac.ts (the seed list cannot drift)', async () => {
    const seed = await import('../../database/scripts/seed-reference-data.js');
    expect([...seed.MODULE_KEYS].sort()).toEqual([...MODULES].sort());
    for (const plan of seed.PLACEHOLDER_PLANS) {
      const keys = seed.placeholderEntitlements(plan).map((e) => e.featureKey);
      expect(keys.sort()).toEqual([...FEATURE_KEYS].sort());
    }
  });

  it('every plan in the staging reference set grants exactly the feature keys rbac.ts defines', async () => {
    const ref = await import('../../database/scripts/seed-reference.js');
    const set = ref.loadReferenceSet(ref.referenceSetDir('staging'));
    for (const plan of set.plans) {
      const keys = plan.entitlements.map((e) => e.featureKey);
      expect(keys.sort(), plan.code).toEqual([...FEATURE_KEYS].sort());
    }
  });
});

// ---- HTTP: real server, real database ---------------------------------------------------------

class CapturingMailer implements Mailer {
  readonly sent: MailMessage[] = [];
  constructor(private readonly inner: Mailer) {}
  async send(message: MailMessage): Promise<void> {
    this.sent.push(message);
    await this.inner.send(message);
  }
  inviteToken(to: string): string {
    const mail = this.sent.filter((m) => m.to === to && m.subject.includes('invited')).at(-1);
    if (!mail) throw new Error(`no invitation email captured for ${to}`);
    return new URL(/(https?:\/\/\S+)/.exec(mail.text)![1]!).searchParams.get('token')!;
  }
}

let server: AuthServer;
let owner: OwnerClient;
let mailer: CapturingMailer;
/** The real routes plus module routes that exist only in these tests. */
let moduleServer: AuthServer;

interface Actor {
  browser: Browser;
  userId: string;
  email: string;
}
interface Admin extends Actor {
  tenantId: string;
}

const suffix = () => randomBytes(4).toString('hex');

async function newUser(label: string): Promise<Actor> {
  const browser = new Browser(server);
  const email = uniqueEmail(label);
  const userId = await signUpVerifiedAndSignIn(browser, email);
  return { browser, userId, email };
}

async function makePlan(keys: string[], limits: Record<string, number> = {}) {
  return owner.plan.create({
    data: {
      code: `T-${suffix()}`,
      name: 'Test plan',
      entitlements: {
        create: [
          ...keys.map((featureKey) => ({ featureKey, enabled: true })),
          ...Object.entries(limits).map(([featureKey, limitValue]) => ({
            featureKey,
            enabled: true,
            limitValue,
          })),
        ],
      },
    },
  });
}

interface SubscriptionOpts {
  status?: 'TRIALING' | 'ACTIVE' | 'EXPIRED' | 'CANCELLED';
  trialEndsAt?: Date | null;
  currentPeriodEnd?: Date | null;
}

async function subscribe(tenant: string, planId: string, opts: SubscriptionOpts = {}) {
  return owner.subscription.create({
    data: {
      tenantId: tenant,
      planId,
      status: opts.status ?? 'ACTIVE',
      startsAt: new Date(Date.now() - 60_000),
      trialEndsAt: opts.trialEndsAt ?? null,
      currentPeriodEnd: opts.currentPeriodEnd ?? null,
    },
  });
}

/** A CLIENT_ADMIN (MFA enrolled) of a fresh tenant on `planId`. */
async function newAdmin(
  label: string,
  planId: string,
  opts: SubscriptionOpts = {},
): Promise<Admin> {
  const user = await newUser(label);
  const tenant = await seedTenant(owner, user.userId);
  await seedMembership(owner, tenant.id, user.userId, 'CLIENT_ADMIN');
  await subscribe(tenant.id, planId, opts);
  await enrollMfa(user.browser);
  expect((await selectTenant(user.browser, tenant.id)).status).toBe(200);
  return { ...user, tenantId: tenant.id };
}

const onModule = (actor: Actor): Browser => {
  const browser = new Browser(moduleServer, actor.browser.ip);
  for (const [k, v] of actor.browser.cookies) browser.cookies.set(k, v);
  return browser;
};

beforeAll(async () => {
  owner = ownerClient();
  const env = loadAuthEnv({ ...process.env, NODE_ENV: 'test', REDIS_URL: inject('redisUrl') });
  mailer = new CapturingMailer(new SmtpMailer(env));
  server = createAuthServer({ env, mailer });

  const ok = (name: string) => async () => ({ body: { ok: name } });
  const routes: RouteDefinition[] = [
    defineRoute({
      method: 'GET',
      path: '/api/v1/test/consent',
      auth: 'tenant',
      permission: { action: 'read', module: 'consent' },
      handler: ok('consent-read'),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/v1/test/consent',
      auth: 'tenant',
      permission: { action: 'create', module: 'consent' },
      handler: ok('consent-create'),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/v1/test/withdraw',
      auth: 'tenant',
      permission: { action: 'create', module: 'consent', essentialRights: true },
      handler: ok('withdraw'),
    }),
    defineRoute({
      method: 'GET',
      path: '/api/v1/test/ropa',
      auth: 'tenant',
      permission: { action: 'read', module: 'ropa' },
      handler: ok('ropa-read'),
    }),
    ...(['create', 'update', 'delete', 'approve'] as const).map((action) =>
      defineRoute({
        method: 'POST',
        path: `/api/v1/test/ropa/${action}`,
        auth: 'tenant',
        permission: { action, module: 'ropa' },
        handler: ok(`ropa-${action}`),
      }),
    ),
  ];
  const hasher = LookupHasher.fromEnv({ LOOKUP_HMAC_KEY: env.LOOKUP_HMAC_KEY });
  const router = createRouter({ auth: server.auth, env, hasher }, [...server.routes, ...routes]);
  moduleServer = { ...server, handle: (request) => router.handle(request) };
});

afterAll(async () => {
  await server.close();
  await owner.$disconnect();
});

describe('a tenant route for module X needs module.X', () => {
  it('403 entitlement_required without it; tenant_admin routes never need a plan row', async () => {
    const plan = await makePlan(['module.consent']);
    const admin = await newAdmin('mod-x', plan.id);
    const b = onModule(admin);
    expect((await b.json('/api/v1/test/consent')).status).toBe(200);
    const denied = await b.json('/api/v1/test/ropa');
    expect(denied.status).toBe(403);
    expect(code(denied)).toBe('entitlement_required');
    // tenant_admin is exempt: the plan above has no module.tenant_admin row.
    expect((await b.json('/api/v1/tenant/members')).status).toBe(200);
  });

  it('a per-tenant override grants a module the plan lacks, until it expires', async () => {
    const plan = await makePlan(['module.consent']);
    const admin = await newAdmin('mod-override', plan.id);
    const b = onModule(admin);
    expect((await b.json('/api/v1/test/ropa')).status).toBe(403);

    const override = await owner.entitlementOverride.create({
      data: {
        tenantId: admin.tenantId,
        featureKey: 'module.ropa',
        enabled: true,
        reason: 'test grant',
        createdById: admin.userId,
        expiresAt: new Date(Date.now() + DAY),
      },
    });
    expect((await b.json('/api/v1/test/ropa')).status).toBe(200);

    await owner.entitlementOverride.update({
      where: { id: override.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const after = await b.json('/api/v1/test/ropa');
    expect(after.status).toBe(403);
    expect(code(after)).toBe('entitlement_required');
  });

  it('a disabling override removes a module the plan grants', async () => {
    const plan = await makePlan(['module.consent', 'module.ropa']);
    const admin = await newAdmin('mod-disable', plan.id);
    const b = onModule(admin);
    expect((await b.json('/api/v1/test/ropa')).status).toBe(200);
    await owner.entitlementOverride.create({
      data: {
        tenantId: admin.tenantId,
        featureKey: 'module.ropa',
        enabled: false,
        reason: 'test removal',
        createdById: admin.userId,
      },
    });
    expect(code(await b.json('/api/v1/test/ropa'))).toBe('entitlement_required');
  });

  it("another tenant's override or plan never leaks across tenants", async () => {
    const planA = await makePlan(['module.consent', 'module.ropa']);
    const planB = await makePlan(['module.consent']);
    const a = await newAdmin('leak-a', planA.id);
    const b = await newAdmin('leak-b', planB.id);
    expect((await onModule(a).json('/api/v1/test/ropa')).status).toBe(200);
    expect((await onModule(b).json('/api/v1/test/ropa')).status).toBe(403);
  });

  it('a CANCELLED subscription is not current: its plan grants nothing', async () => {
    const plan = await makePlan(['module.consent']);
    const admin = await newAdmin('cancelled', plan.id, { status: 'CANCELLED' });
    expect(code(await onModule(admin).json('/api/v1/test/consent'))).toBe('entitlement_required');
  });
});

describe('an expired subscription', () => {
  const trialOver = { status: 'TRIALING' as const, trialEndsAt: new Date(Date.now() - 1000) };

  it('keeps reads and tenant administration, refuses create/update/delete/approve with 402', async () => {
    const plan = await makePlan(ALL_MODULES);
    const admin = await newAdmin('expired-trial', plan.id, trialOver);
    const b = onModule(admin);

    expect((await b.json('/api/v1/test/consent')).status).toBe(200);
    expect((await b.json('/api/v1/test/ropa')).status).toBe(200);
    expect((await b.json('/api/v1/tenant/members')).status).toBe(200);

    for (const path of [
      '/api/v1/test/consent',
      '/api/v1/test/ropa/create',
      '/api/v1/test/ropa/update',
      '/api/v1/test/ropa/delete',
      '/api/v1/test/ropa/approve',
    ]) {
      const res = await b.json(path, { body: {} });
      expect(res.status, path).toBe(402);
      expect(code(res), path).toBe('subscription_expired');
    }
    // Data Principal routes are never blocked by the subscription.
    expect((await b.json('/api/v1/test/withdraw', { body: {} })).status).toBe(200);
    // Tenant administration still works: the admin can manage people.
    const target = await newUser('expired-target');
    const m = await seedMembership(owner, admin.tenantId, target.userId, 'AUDITOR');
    const revoke = await b.json(`/api/v1/tenant/members/${m.id}/revoke`, { body: {} });
    expect(revoke.status).toBe(200);
  });

  it('an ACTIVE subscription past its period end behaves the same', async () => {
    const plan = await makePlan(ALL_MODULES);
    const admin = await newAdmin('expired-active', plan.id, {
      status: 'ACTIVE',
      currentPeriodEnd: new Date(Date.now() - 1000),
    });
    const b = onModule(admin);
    expect((await b.json('/api/v1/test/consent')).status).toBe(200);
    expect(code(await b.json('/api/v1/test/consent', { body: {} }))).toBe('subscription_expired');
  });

  it('is evaluated at read time: extending the end date reopens writes at once', async () => {
    const plan = await makePlan(ALL_MODULES);
    const admin = await newAdmin('expired-then-extended', plan.id, trialOver);
    const b = onModule(admin);
    expect((await b.json('/api/v1/test/consent', { body: {} })).status).toBe(402);
    await owner.subscription.updateMany({
      where: { tenantId: admin.tenantId },
      data: { trialEndsAt: new Date(Date.now() + DAY) },
    });
    expect((await b.json('/api/v1/test/consent', { body: {} })).status).toBe(200);
    // And back: nothing was rewritten, the clock decides.
    await owner.subscription.updateMany({
      where: { tenantId: admin.tenantId },
      data: { trialEndsAt: new Date(Date.now() - 1000) },
    });
    expect((await b.json('/api/v1/test/consent', { body: {} })).status).toBe(402);
  });

  it('a tenant that never had a subscription cannot change business data either', async () => {
    const user = await newUser('no-sub');
    const tenant = await seedTenant(owner, user.userId);
    await seedMembership(owner, tenant.id, user.userId, 'CLIENT_ADMIN');
    await enrollMfa(user.browser);
    await selectTenant(user.browser, tenant.id);
    await owner.entitlementOverride.create({
      data: {
        tenantId: tenant.id,
        featureKey: 'module.consent',
        enabled: true,
        reason: 'test',
        createdById: user.userId,
      },
    });
    const b = onModule(user);
    expect((await b.json('/api/v1/test/consent')).status).toBe(200);
    expect(code(await b.json('/api/v1/test/consent', { body: {} }))).toBe('subscription_expired');
    const sub = await user.browser.json<Schemas['TenantSubscription']>(
      '/api/v1/tenant/subscription',
    );
    expect(sub.body).toMatchObject({ plan: null, status: 'NONE', writable: false });
  });
});

describe('GET /api/v1/tenant/subscription', () => {
  it('reports plan, status, trial end, effective entitlements and usage', async () => {
    const plan = await makePlan(['module.consent', 'module.ropa'], {
      'limit.users': 5,
      'limit.applications': 2,
    });
    const trialEnds = new Date(Date.now() + 5 * DAY);
    const admin = await newAdmin('sub-view', plan.id, {
      status: 'TRIALING',
      trialEndsAt: trialEnds,
    });
    await owner.entitlementOverride.create({
      data: {
        tenantId: admin.tenantId,
        featureKey: 'module.ropa',
        enabled: false,
        reason: 'test',
        createdById: admin.userId,
      },
    });
    await owner.entitlementOverride.create({
      data: {
        tenantId: admin.tenantId,
        featureKey: 'module.vendors',
        enabled: true,
        reason: 'test',
        createdById: admin.userId,
      },
    });
    const pending = await invite(admin, { email: uniqueEmail('pending'), role: 'AUDITOR' });
    expect(pending.status).toBe(201);

    const res = await admin.browser.json<Schemas['TenantSubscription']>(
      '/api/v1/tenant/subscription',
    );
    expect(res.status).toBe(200);
    const body = res.body;
    expect(body).toMatchObject({
      plan: { code: plan.code, name: 'Test plan' },
      status: 'TRIALING',
      writable: true,
      trial_ends_at: trialEnds.toISOString(),
      current_period_end: null,
    });
    const by = new Map(body.entitlements.map((e) => [e.feature_key, e]));
    expect(body.entitlements).toHaveLength(FEATURE_KEYS.length);
    expect(by.get('module.consent')).toMatchObject({ enabled: true, source: 'plan', limit: null });
    expect(by.get('module.ropa')).toMatchObject({ enabled: false, source: 'override' });
    expect(by.get('module.vendors')).toMatchObject({ enabled: true, source: 'override' });
    expect(by.get('module.risk')).toMatchObject({ enabled: false, source: 'none' });
    expect(by.get('module.tenant_admin')).toMatchObject({ enabled: true, source: 'always' });
    expect(by.get('limit.users')).toMatchObject({ enabled: true, limit: 5, source: 'plan' });
    // users = 1 ACTIVE admin + 1 pending invitation.
    expect(body.usage).toEqual([
      { metric: 'users', used: 2, limit: 5 },
      { metric: 'applications', used: 0, limit: 2 },
    ]);
  });

  it('reports EXPIRED with writable=false once the trial is over', async () => {
    const plan = await makePlan(['module.consent']);
    const admin = await newAdmin('sub-view-expired', plan.id, {
      status: 'TRIALING',
      trialEndsAt: new Date(Date.now() - 1000),
    });
    const res = await admin.browser.json<Schemas['TenantSubscription']>(
      '/api/v1/tenant/subscription',
    );
    expect(res.body).toMatchObject({ status: 'EXPIRED', writable: false });
  });

  it('is for admins and officers only, and is 404/403 for everyone else', async () => {
    const plan = await makePlan(['module.consent']);
    const admin = await newAdmin('sub-roles', plan.id);
    expect((await new Browser(server).json('/api/v1/tenant/subscription')).status).toBe(401);
    const officer = await newUser('sub-officer');
    await seedMembership(owner, admin.tenantId, officer.userId, 'PRIVACY_OFFICER');
    await enrollMfa(officer.browser);
    await selectTenant(officer.browser, admin.tenantId);
    expect((await officer.browser.json('/api/v1/tenant/subscription')).status).toBe(200);
    const dept = await newUser('sub-dept');
    await seedMembership(owner, admin.tenantId, dept.userId, 'DEPARTMENT_OWNER');
    await selectTenant(dept.browser, admin.tenantId);
    expect((await dept.browser.json('/api/v1/tenant/subscription')).status).toBe(403);
  });
});

// ---- limit.users -----------------------------------------------------------------------------

const invite = (admin: Actor, body: Record<string, unknown>) =>
  admin.browser.json<Schemas['Invitation']>('/api/v1/users/invite', { body });
const accept = (actor: Actor, token: string) =>
  actor.browser.json<Schemas['AcceptInvitationResponse']>('/api/v1/invitations/accept', {
    body: { token },
  });

describe('limit.users (ACTIVE memberships + pending invitations)', () => {
  it('refuses the invitation that would exceed the limit, and frees the seat on revoke', async () => {
    const plan = await makePlan(['module.consent'], { 'limit.users': 3 });
    const admin = await newAdmin('limit-invite', plan.id); // seat 1 of 3
    const first = await invite(admin, { email: uniqueEmail('l1'), role: 'AUDITOR' });
    const second = await invite(admin, { email: uniqueEmail('l2'), role: 'AUDITOR' });
    expect([first.status, second.status]).toEqual([201, 201]); // seats 2 and 3 (pending)
    const third = await invite(admin, { email: uniqueEmail('l3'), role: 'AUDITOR' });
    expect(third.status).toBe(403);
    expect(code(third)).toBe('limit_exceeded');
    expect(await owner.invitation.count({ where: { tenantId: admin.tenantId } })).toBe(2);

    const revoked = await admin.browser.json(`/api/v1/tenant/invitations/${first.body.id}/revoke`, {
      body: {},
    });
    expect(revoked.status).toBe(200);
    expect((await invite(admin, { email: uniqueEmail('l4'), role: 'AUDITOR' })).status).toBe(201);
  });

  it('re-inviting the same address replaces the pending seat instead of taking another', async () => {
    const plan = await makePlan(['module.consent'], { 'limit.users': 2 });
    const admin = await newAdmin('limit-reinvite', plan.id);
    const email = uniqueEmail('same');
    expect((await invite(admin, { email, role: 'AUDITOR' })).status).toBe(201);
    expect((await invite(admin, { email, role: 'CONSULTANT' })).status).toBe(201);
    expect((await invite(admin, { email: uniqueEmail('other'), role: 'AUDITOR' })).status).toBe(
      403,
    );
  });

  it('an expired invitation no longer holds a seat', async () => {
    const plan = await makePlan(['module.consent'], { 'limit.users': 2 });
    const admin = await newAdmin('limit-expired-seat', plan.id);
    const first = await invite(admin, { email: uniqueEmail('e1'), role: 'AUDITOR' });
    expect((await invite(admin, { email: uniqueEmail('e2'), role: 'AUDITOR' })).status).toBe(403);
    await owner.invitation.update({
      where: { id: first.body.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect((await invite(admin, { email: uniqueEmail('e3'), role: 'AUDITOR' })).status).toBe(201);
  });

  it('a plan without limit.users cannot invite anyone (a missing limit is 0, not unlimited)', async () => {
    const plan = await makePlan(['module.consent']);
    const admin = await newAdmin('limit-none', plan.id);
    const res = await invite(admin, { email: uniqueEmail('n1'), role: 'AUDITOR' });
    expect(res.status).toBe(403);
    expect(code(res)).toBe('limit_exceeded');
  });

  it('an override raises the limit; a disabling override closes it', async () => {
    const plan = await makePlan(['module.consent'], { 'limit.users': 1 });
    const admin = await newAdmin('limit-override', plan.id);
    expect(code(await invite(admin, { email: uniqueEmail('o1'), role: 'AUDITOR' }))).toBe(
      'limit_exceeded',
    );
    await owner.entitlementOverride.create({
      data: {
        tenantId: admin.tenantId,
        featureKey: 'limit.users',
        enabled: true,
        limitValue: 3,
        reason: 'test',
        createdById: admin.userId,
      },
    });
    expect((await invite(admin, { email: uniqueEmail('o2'), role: 'AUDITOR' })).status).toBe(201);
    await owner.entitlementOverride.updateMany({
      where: { tenantId: admin.tenantId, featureKey: 'limit.users' },
      data: { enabled: false, limitValue: null },
    });
    expect(code(await invite(admin, { email: uniqueEmail('o3'), role: 'AUDITOR' }))).toBe(
      'limit_exceeded',
    );
  });

  it('accepting counts seats too: a limit lowered after the invitation refuses the accept and keeps it pending', async () => {
    const plan = await makePlan(['module.consent'], { 'limit.users': 3 });
    const admin = await newAdmin('limit-accept', plan.id);
    const invitee = await newUser('limit-invitee');
    expect((await invite(admin, { email: invitee.email, role: 'AUDITOR' })).status).toBe(201);
    const token = mailer.inviteToken(invitee.email);

    await owner.entitlementOverride.create({
      data: {
        tenantId: admin.tenantId,
        featureKey: 'limit.users',
        enabled: true,
        limitValue: 1, // the admin alone fills it
        reason: 'test',
        createdById: admin.userId,
      },
    });
    const refused = await accept(invitee, token);
    expect(refused.status).toBe(403);
    expect(code(refused)).toBe('limit_exceeded');
    expect(await owner.membership.count({ where: { tenantId: admin.tenantId } })).toBe(1);
    const row = await owner.invitation.findFirstOrThrow({ where: { tenantId: admin.tenantId } });
    expect(row.status).toBe('PENDING'); // the refusal rolled the claim back

    await owner.entitlementOverride.updateMany({
      where: { tenantId: admin.tenantId },
      data: { limitValue: 2 },
    });
    expect((await accept(invitee, token)).status).toBe(200);
  });

  it('accepting a pending invitation does not need a second seat', async () => {
    const plan = await makePlan(['module.consent'], { 'limit.users': 2 });
    const admin = await newAdmin('limit-accept-ok', plan.id);
    const invitee = await newUser('limit-invitee-ok');
    expect((await invite(admin, { email: invitee.email, role: 'AUDITOR' })).status).toBe(201);
    expect((await accept(invitee, mailer.inviteToken(invitee.email))).status).toBe(200);
    expect(
      await owner.membership.count({ where: { tenantId: admin.tenantId, status: 'ACTIVE' } }),
    ).toBe(2);
  });

  it('parallel invitations for the last seat: exactly one wins', async () => {
    const plan = await makePlan(['module.consent'], { 'limit.users': 2 });
    const admin = await newAdmin('limit-race', plan.id);
    const results = await Promise.all(
      Array.from({ length: 4 }, (_, i) =>
        invite(admin, { email: uniqueEmail(`race${i}`), role: 'AUDITOR' }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 403, 403, 403]);
    expect(await owner.invitation.count({ where: { tenantId: admin.tenantId } })).toBe(1);
  });
});
