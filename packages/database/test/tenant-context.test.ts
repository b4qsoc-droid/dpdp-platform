import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  TenantContextError,
  TenantJobError,
  tenantJobPayload,
  withPlatform,
  withTenant,
  withTenantJob,
  withUser,
  type PlatformDb,
  type TenantContext,
} from '../src/index.js';
import {
  getClient,
  isVerifiedApplicationDomain,
  isVerifiedSdkHostname,
  loadActiveMembership,
  mintPlatformContext,
  mintTenantContext,
  mintUserContext,
  resolveSiteKey,
} from '../src/internal.js';
import {
  createOwnerClient,
  seedApplication,
  seedMembership,
  seedSubscription,
  seedTenant,
  seedUser,
  type OwnerClient,
} from '../test-support/index.js';

let owner: OwnerClient;
let tenantA: string;
let tenantB: string;
let tenantClosed: string;
let userA: string;
let userB: string;
let userC: string;
let ctxA: TenantContext;
let ctxB: TenantContext;

function sessionCtx(tenantId: string, userId: string): TenantContext {
  return mintTenantContext({
    tenantId,
    userId,
    actorType: 'USER',
    actorId: userId,
    source: 'session',
    requestId: randomUUID(),
    ipHash: null,
    userAgentHash: null,
  });
}

beforeAll(async () => {
  owner = createOwnerClient(inject('dbUrls').owner);
  userA = (await seedUser(owner)).id;
  userB = (await seedUser(owner)).id;
  userC = (await seedUser(owner)).id;
  tenantA = (await seedTenant(owner, userA)).id;
  tenantB = (await seedTenant(owner, userB)).id;
  tenantClosed = (await seedTenant(owner, userA, 'CLOSED')).id;
  await seedMembership(owner, tenantA, userA, 'CLIENT_ADMIN');
  await seedMembership(owner, tenantB, userB, 'CLIENT_ADMIN');
  await seedMembership(owner, tenantA, userC, 'PRIVACY_OFFICER', 'REVOKED');
  await seedMembership(owner, tenantB, userC, 'AUDITOR');
  ctxA = sessionCtx(tenantA, userA);
  ctxB = sessionCtx(tenantB, userB);
});

afterAll(async () => {
  await owner.$disconnect();
});

describe('withTenant: isolation', () => {
  it('reads and writes only the context tenant; cross-tenant ids are invisible', async () => {
    const dept = await withTenant(ctxA, (db) =>
      db.department.create({ data: { tenantId: tenantA, name: 'Operations' } }),
    );
    expect(
      await withTenant(ctxA, (db) => db.department.findUnique({ where: { id: dept.id } })),
    ).not.toBeNull();

    // Tenant B: guessed id returns nothing, updates and deletes affect nothing.
    expect(
      await withTenant(ctxB, (db) => db.department.findUnique({ where: { id: dept.id } })),
    ).toBeNull();
    expect(await withTenant(ctxB, (db) => db.department.findMany())).toEqual([]);
    expect(
      await withTenant(ctxB, (db) =>
        db.department.updateMany({ where: { id: dept.id }, data: { name: 'x' } }),
      ),
    ).toEqual({
      count: 0,
    });
    expect(
      await withTenant(ctxB, (db) => db.department.deleteMany({ where: { id: dept.id } })),
    ).toEqual({ count: 0 });
    await expect(
      withTenant(ctxB, (db) =>
        db.department.update({ where: { id: dept.id }, data: { name: 'x' } }),
      ),
    ).rejects.toThrow();
  });

  it('rejects inserting a row for another tenant (RLS WITH CHECK)', async () => {
    await expect(
      withTenant(ctxB, (db) =>
        db.department.create({ data: { tenantId: tenantA, name: 'Injected' } }),
      ),
    ).rejects.toThrow(/row-level security|violates/i);
  });

  it('sees no tenant rows and no context outside withTenant (fail closed, no leakage on pooled connections)', async () => {
    await withTenant(ctxA, (db) => db.department.findMany());
    const app = getClient('app');
    expect(await app.department.findMany()).toEqual([]);
    const rows = await app.$queryRaw<
      { t: string | null }[]
    >`SELECT current_setting('app.tenant_id', true) AS t`;
    expect(rows[0]?.t ?? '').toBe('');
  });

  it('rolls back the whole transaction on error', async () => {
    await expect(
      withTenant(ctxA, async (db) => {
        await db.department.create({ data: { tenantId: tenantA, name: 'Rolled back' } });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(
      await withTenant(ctxA, (db) => db.department.findFirst({ where: { name: 'Rolled back' } })),
    ).toBeNull();
  });
});

describe('withTenant: context integrity', () => {
  it('rejects forged or copied contexts (tenant never comes from request input)', async () => {
    const forged = {
      kind: 'tenant',
      tenantId: tenantA,
      userId: userB,
      actorType: 'USER',
      actorId: userB,
      source: 'session',
    };
    await expect(
      withTenant(forged as unknown as TenantContext, async () => 1),
    ).rejects.toBeInstanceOf(TenantContextError);
    await expect(withTenant({ ...ctxA }, async () => 1)).rejects.toBeInstanceOf(TenantContextError);
    expect(() => {
      (ctxA as { tenantId: string }).tenantId = tenantB;
    }).toThrow(TypeError);
  });

  it('rejects malformed ids at mint time', () => {
    expect(() => sessionCtx('not-a-uuid', userA)).toThrow(TenantContextError);
  });

  it('blocks unsafe raw SQL inside a scoped transaction', async () => {
    await expect(
      withTenant(ctxA, async (db) =>
        (db as unknown as { $queryRawUnsafe: (q: string) => Promise<unknown> }).$queryRawUnsafe(
          'SELECT 1',
        ),
      ),
    ).rejects.toBeInstanceOf(TenantContextError);
  });
});

describe('withTenant: user-scope policies do not widen a tenant context', () => {
  it('a member of two tenants sees only the current tenant memberships and tenant row', async () => {
    const userD = (await seedUser(owner)).id;
    await seedMembership(owner, tenantA, userD, 'CONSULTANT');
    await seedMembership(owner, tenantB, userD, 'CONSULTANT');
    const ctx = sessionCtx(tenantA, userD);
    const seen = await withTenant(ctx, async (db) => ({
      memberships: await db.membership.findMany({ select: { tenantId: true } }),
      tenants: await db.tenant.findMany({ select: { id: true } }),
    }));
    expect(new Set(seen.memberships.map((m) => m.tenantId))).toEqual(new Set([tenantA]));
    expect(seen.tenants.map((t) => t.id)).toEqual([tenantA]);
  });
});

describe('withTenantJob', () => {
  it('runs under the tenant from the payload (JSON round-trip as through Redis)', async () => {
    const payload = JSON.parse(JSON.stringify(tenantJobPayload(ctxA)));
    const result = await withTenantJob(payload, async (db, ctx) => ({
      depts: await db.department.findMany({ select: { tenantId: true } }),
      ctx,
    }));
    expect(result.ctx.tenantId).toBe(tenantA);
    expect(result.ctx.actorType).toBe('SYSTEM');
    expect(result.ctx.source).toBe('job');
    expect(result.depts.every((d) => d.tenantId === tenantA)).toBe(true);
  });

  it('rejects malformed payloads, unknown tenants and closed tenants', async () => {
    const run = (p: unknown) => withTenantJob(p, async () => 'ran');
    await expect(run(null)).rejects.toMatchObject({ code: 'invalid_payload' });
    await expect(run({ tenantId: "' OR 1=1 --" })).rejects.toMatchObject({
      code: 'invalid_payload',
    });
    await expect(run({ tenantId: randomUUID() })).rejects.toMatchObject({
      code: 'tenant_not_found',
    });
    await expect(run({ tenantId: tenantClosed })).rejects.toMatchObject({ code: 'tenant_closed' });
    await expect(run({ tenantId: randomUUID() })).rejects.toBeInstanceOf(TenantJobError);
  });
});

describe('withUser', () => {
  it('lists the user own memberships, but only tenants with an ACTIVE membership', async () => {
    const result = await withUser(mintUserContext(userC), async (db) => ({
      memberships: await db.membership.findMany({ select: { tenantId: true, status: true } }),
      tenants: await db.tenant.findMany({ select: { id: true } }),
      departments: await db.department.findMany(),
    }));
    expect(result.memberships.map((m) => m.tenantId).sort()).toEqual([tenantA, tenantB].sort());
    expect(result.tenants.map((t) => t.id)).toEqual([tenantB]);
    expect(result.departments).toEqual([]);
  });
});

describe('withPlatform: operator has no tenant data access', () => {
  const platformCtx = () =>
    mintPlatformContext({
      userId: userA,
      staffId: randomUUID(),
      role: 'SUPER_ADMIN',
      requestId: null,
      ipHash: null,
    });

  it('can read tenant lifecycle data', async () => {
    const ids = await withPlatform(platformCtx(), (db) =>
      db.tenant.findMany({ select: { id: true } }),
    );
    expect(ids.map((t) => t.id)).toEqual(expect.arrayContaining([tenantA, tenantB]));
  });

  const denied: [string, (db: PlatformDb) => Promise<unknown>][] = [
    ['departments', (db) => db.department.findMany()],
    ['audit_events', (db) => db.auditEvent.findMany()],
    ['memberships', (db) => db.membership.findMany()],
    ['consent_events', (db) => db.consentEvent.findMany()],
  ];
  it.each(denied)('is denied %s', async (_name, query) => {
    await expect(withPlatform(platformCtx(), query)).rejects.toThrow(/permission denied/i);
  });

  it('rejects a tenant context where a platform context is required', async () => {
    await expect(withPlatform(ctxA as never, async () => 1)).rejects.toBeInstanceOf(
      TenantContextError,
    );
  });
});

describe('loadActiveMembership (session -> tenant resolution)', () => {
  it('returns role, scopes and entitlements (plan minus disabled overrides)', async () => {
    await seedSubscription(owner, tenantA, ['module.consent', 'module.ropa']);
    await owner.entitlementOverride.create({
      data: {
        tenantId: tenantA,
        featureKey: 'module.ropa',
        enabled: false,
        reason: 'test',
        createdById: userA,
      },
    });
    const m = await loadActiveMembership(userA, tenantA);
    expect(m).toMatchObject({
      role: 'CLIENT_ADMIN',
      tenantId: tenantA,
      tenantStatus: 'ACTIVE',
      entitlements: ['module.consent'],
    });
  });

  it('returns null for another tenant, a revoked membership, or a malformed id', async () => {
    expect(await loadActiveMembership(userA, tenantB)).toBeNull();
    expect(await loadActiveMembership(userC, tenantA)).toBeNull();
    expect(await loadActiveMembership(userA, 'x')).toBeNull();
    expect(await loadActiveMembership(userC, tenantB)).toMatchObject({
      role: 'AUDITOR',
      entitlements: [],
    });
  });
});

describe('site key resolution', () => {
  it('resolves the tenant from the site key and accepts only that application verified domains', async () => {
    const appA = await seedApplication(owner, tenantA, userA, 'www.a.example.test');
    const appB = await seedApplication(owner, tenantB, userB, 'www.b.example.test');
    expect(await resolveSiteKey(appA.siteKey)).toMatchObject({
      tenantId: tenantA,
      applicationId: appA.id,
    });
    expect(await resolveSiteKey('sk_unknown_0000000000')).toBeNull();
    expect(await isVerifiedApplicationDomain(tenantA, appA.id, 'WWW.A.example.test')).toBe(true);
    expect(await isVerifiedApplicationDomain(tenantA, appA.id, 'www.b.example.test')).toBe(false);
    // Cross-tenant: B's application id under A's context is invisible.
    expect(await isVerifiedApplicationDomain(tenantA, appB.id, 'www.b.example.test')).toBe(false);
  });

  it('the CORS preflight check answers a boolean for verified domains of active applications only', async () => {
    const host = (label: string) => `${label}-${randomUUID().slice(0, 8)}.example.test`;
    const verified = host('ok');
    await seedApplication(owner, tenantA, userA, verified);
    expect(await isVerifiedSdkHostname(verified)).toBe(true);
    expect(await isVerifiedSdkHostname(verified.toUpperCase())).toBe(true);
    expect(await isVerifiedSdkHostname(host('unknown'))).toBe(false);
    expect(await isVerifiedSdkHostname('not a hostname')).toBe(false);
    expect(await isVerifiedSdkHostname('')).toBe(false);

    const pending = host('pending');
    const app = await seedApplication(owner, tenantA, userA);
    await owner.applicationDomain.create({
      data: {
        tenantId: tenantA,
        applicationId: app.id,
        hostname: pending,
        method: 'DNS_TXT',
        verificationTokenHash: 'b'.repeat(64),
        status: 'PENDING',
      },
    });
    expect(await isVerifiedSdkHostname(pending)).toBe(false);

    const disabled = host('disabled');
    const off = await seedApplication(owner, tenantA, userA, disabled);
    await owner.application.update({ where: { id: off.id }, data: { status: 'DISABLED' } });
    expect(await isVerifiedSdkHostname(disabled)).toBe(false);

    const closed = host('closed');
    await seedApplication(owner, tenantClosed, userA, closed);
    expect(await isVerifiedSdkHostname(closed)).toBe(false);
  });
});
