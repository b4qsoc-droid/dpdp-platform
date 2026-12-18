/**
 * Database-level guarantees behind M01/M03: the platform ledger and its verifier, the support-access
 * grant state machine and privileges, and the narrowed dpdp_app / dpdp_platform grants. These hold
 * even if application code is wrong, which is why they are tested below the HTTP layer.
 * Synthetic @example.test data only.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  verifyPlatformAuditChain,
  withPlatform,
  withTenant,
  writePlatformAuditEvent,
  writeTenantAuditAsPlatform,
  type PlatformContext,
  type TenantContext,
} from '../src/index.js';
import { mintPlatformContext, mintTenantContext } from '../src/internal.js';
import {
  createOwnerClient,
  seedMembership,
  seedPlatformStaff,
  seedTenant,
  seedUser,
  type OwnerClient,
} from '../test-support/index.js';

let owner: OwnerClient;
let tenantA: string;
let tenantB: string;
let adminA: string;
let staffUser: string;
let otherStaffUser: string;
let outsiderUser: string;
let staffCtx: PlatformContext;
let otherStaffCtx: PlatformContext;
let outsiderCtx: PlatformContext;
let ctxA: TenantContext;

function platformCtx(userId: string, staffId: string): PlatformContext {
  return mintPlatformContext({
    userId,
    staffId,
    role: 'SUPPORT',
    requestId: randomUUID(),
    ipHash: 'b'.repeat(64),
  });
}

beforeAll(async () => {
  owner = createOwnerClient(inject('dbUrls').owner);
  adminA = (await seedUser(owner)).id;
  const adminB = (await seedUser(owner)).id;
  tenantA = (await seedTenant(owner, adminA)).id;
  tenantB = (await seedTenant(owner, adminB)).id;
  await seedMembership(owner, tenantA, adminA, 'CLIENT_ADMIN');
  await seedMembership(owner, tenantB, adminB, 'CLIENT_ADMIN');

  staffUser = (await seedUser(owner)).id;
  otherStaffUser = (await seedUser(owner)).id;
  outsiderUser = (await seedUser(owner)).id; // not platform staff
  const s1 = await seedPlatformStaff(owner, staffUser, 'SUPPORT');
  const s2 = await seedPlatformStaff(owner, otherStaffUser, 'SUPPORT');
  staffCtx = platformCtx(staffUser, s1.id);
  otherStaffCtx = platformCtx(otherStaffUser, s2.id);
  outsiderCtx = platformCtx(outsiderUser, randomUUID());
  ctxA = mintTenantContext({
    tenantId: tenantA,
    userId: adminA,
    actorType: 'USER',
    actorId: adminA,
    source: 'session',
    requestId: randomUUID(),
    ipHash: 'a'.repeat(64),
    userAgentHash: null,
  });
});

afterAll(async () => {
  await owner.$disconnect();
});

/** Staff request: the only grant insert the platform role may make. */
const requestGrant = (ctx: PlatformContext, tenantId: string, minutes = 60) =>
  withPlatform(ctx, (db) =>
    db.supportAccessGrant.create({
      data: {
        tenantId,
        staffUserId: ctx.userId,
        reason: 'synthetic reason for a test',
        requestedDurationMinutes: minutes,
      },
      select: { id: true },
    }),
  );

/** Tenant admin decision through dpdp_app. */
const decide = (id: string, data: Record<string, unknown>) =>
  withTenant(ctxA, (db) => db.supportAccessGrant.update({ where: { id }, data }));

const approveData = (minutes: number, extra: Record<string, unknown> = {}) => {
  const now = new Date();
  return {
    status: 'APPROVED',
    decidedById: adminA,
    decidedAt: now,
    startsAt: now,
    expiresAt: new Date(now.getTime() + minutes * 60_000),
    ...extra,
  };
};

describe('platform audit ledger', () => {
  it('chains events and the verifier confirms them', async () => {
    const before = await withPlatform(staffCtx, (db) => verifyPlatformAuditChain(db, staffCtx));
    const [e1, e2] = await withPlatform(staffCtx, async (db) => [
      await writePlatformAuditEvent(db, staffCtx, { action: 'tenant.viewed', tenantRef: tenantA }),
      await writePlatformAuditEvent(db, staffCtx, { action: 'tenant.list_viewed' }),
    ]);
    expect(e2!.seq).toBe(e1!.seq + 1n);
    const after = await withPlatform(staffCtx, (db) => verifyPlatformAuditChain(db, staffCtx));
    expect(after).toMatchObject({ ok: true, firstBadSeq: null });
    expect(after.checked).toBe(before.checked + 2);
  });

  it('is append-only for the platform role', async () => {
    await expect(
      withPlatform(staffCtx, (db) =>
        db.platformAuditEvent.updateMany({ data: { action: 'tampered.x' } }),
      ),
    ).rejects.toThrow(/permission denied/i);
    await expect(
      withPlatform(staffCtx, (db) => db.platformAuditEvent.deleteMany()),
    ).rejects.toThrow(/permission denied/i);
  });

  it('the application role cannot read or write it', async () => {
    await expect(
      withTenant(ctxA, (db) => db.$queryRaw`SELECT 1 FROM platform_audit_events LIMIT 1`),
    ).rejects.toThrow(/permission denied/i);
  });

  it('the verifier flags the altered row (rolled-back tamper as the owner)', async () => {
    await withPlatform(staffCtx, async (db) => {
      for (const action of ['chain.one', 'chain.two', 'chain.three'])
        await writePlatformAuditEvent(db, staffCtx, { action });
    });
    const rolledBack = new Error('rollback');
    let seen: { ok: boolean; first_bad_seq: bigint | null } | null = null;
    let target: bigint | null = null;
    await owner
      .$transaction(async (tx) => {
        const [row] = await tx.$queryRaw<{ seq: bigint }[]>`
          SELECT seq FROM platform_audit_events WHERE action = 'chain.two' ORDER BY seq DESC LIMIT 1`;
        target = row!.seq;
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.$executeRaw`UPDATE platform_audit_events SET action = 'chain.forged' WHERE seq = ${target}`;
        await tx.$executeRaw`SET LOCAL session_replication_role = origin`;
        const [res] = await tx.$queryRaw<
          { ok: boolean; first_bad_seq: bigint | null }[]
        >`SELECT * FROM app_verify_platform_audit_chain()`;
        seen = res!;
        throw rolledBack;
      })
      .catch((err: unknown) => {
        if (err !== rolledBack) throw err;
      });
    expect(seen).not.toBeNull();
    expect(seen!.ok).toBe(false);
    expect(seen!.first_bad_seq).toBe(target);
    // The rollback left the real chain intact.
    expect((await withPlatform(staffCtx, (db) => verifyPlatformAuditChain(db, staffCtx))).ok).toBe(
      true,
    );
  });
});

describe('support access: who can write what', () => {
  it('staff can request a grant for themselves, and only as REQUESTED', async () => {
    const grant = await requestGrant(staffCtx, tenantA, 45);
    const row = await owner.supportAccessGrant.findUniqueOrThrow({ where: { id: grant.id } });
    expect(row).toMatchObject({
      status: 'REQUESTED',
      allowWrite: false,
      staffUserId: staffUser,
      requestedDurationMinutes: 45,
      decidedById: null,
      startsAt: null,
      expiresAt: null,
    });
  });

  it('refuses a request that is pre-approved, writable, pre-dated, or made for someone else', async () => {
    const now = new Date();
    const base = {
      tenantId: tenantA,
      staffUserId: staffUser,
      reason: 'synthetic reason for a test',
      requestedDurationMinutes: 30,
    };
    const attempts: Record<string, Record<string, unknown>> = {
      'pre-approved': {
        status: 'APPROVED',
        startsAt: now,
        expiresAt: new Date(now.getTime() + 60_000),
      },
      writable: { allowWrite: true },
      'decided by self': { decidedById: staffUser, decidedAt: now },
      'window set': { startsAt: now, expiresAt: new Date(now.getTime() + 60_000) },
      'already revoked': { revokedAt: now },
      'for another staff member': { staffUserId: otherStaffUser },
      'duration 0': { requestedDurationMinutes: 0 },
      'duration 481': { requestedDurationMinutes: 481 },
    };
    for (const [name, extra] of Object.entries(attempts)) {
      await expect(
        withPlatform(staffCtx, (db) =>
          db.supportAccessGrant.create({ data: { ...base, ...extra } as never }),
        ),
        name,
      ).rejects.toThrow();
    }
  });

  it('a user who is not active platform staff cannot request', async () => {
    await expect(requestGrant(outsiderCtx, tenantA)).rejects.toThrow();
    await owner.platformStaff.updateMany({
      where: { userId: otherStaffUser },
      data: { isActive: false },
    });
    await expect(requestGrant(otherStaffCtx, tenantA)).rejects.toThrow();
    await owner.platformStaff.updateMany({
      where: { userId: otherStaffUser },
      data: { isActive: true },
    });
    expect((await requestGrant(otherStaffCtx, tenantA)).id).toBeTruthy();
  });

  it('the platform role can read grants but never update or delete them', async () => {
    const grant = await requestGrant(staffCtx, tenantB);
    const seen = await withPlatform(staffCtx, (db) =>
      db.supportAccessGrant.findUnique({ where: { id: grant.id } }),
    );
    expect(seen?.id).toBe(grant.id);
    await expect(
      withPlatform(staffCtx, (db) =>
        db.supportAccessGrant.update({ where: { id: grant.id }, data: approveData(30) as never }),
      ),
    ).rejects.toThrow(/permission denied/i);
    await expect(
      withPlatform(staffCtx, (db) => db.supportAccessGrant.delete({ where: { id: grant.id } })),
    ).rejects.toThrow(/permission denied/i);
    expect(
      (await owner.supportAccessGrant.findUniqueOrThrow({ where: { id: grant.id } })).status,
    ).toBe('REQUESTED');
  });

  it('the application role cannot create or delete grants, and sees only its own tenant', async () => {
    await expect(
      withTenant(ctxA, (db) =>
        db.supportAccessGrant.create({
          data: {
            tenantId: tenantA,
            staffUserId: staffUser,
            reason: 'forged by the tenant',
            requestedDurationMinutes: 30,
            status: 'APPROVED',
          },
        }),
      ),
    ).rejects.toThrow(/permission denied/i);
    const grantB = await requestGrant(staffCtx, tenantB);
    expect(
      await withTenant(ctxA, (db) =>
        db.supportAccessGrant.findUnique({ where: { id: grantB.id } }),
      ),
    ).toBeNull();
    await expect(decide(grantB.id, approveData(30))).rejects.toThrow(); // another tenant's row
    expect(
      (await owner.supportAccessGrant.findUniqueOrThrow({ where: { id: grantB.id } })).status,
    ).toBe('REQUESTED');
  });
});

describe('support access: grant state machine (trigger)', () => {
  it('approval: the window may not exceed the requested duration, and must start at the decision', async () => {
    const grant = await requestGrant(staffCtx, tenantA, 30);
    await expect(decide(grant.id, approveData(31))).rejects.toThrow();
    await expect(decide(grant.id, approveData(480))).rejects.toThrow();
    expect(
      (await owner.supportAccessGrant.findUniqueOrThrow({ where: { id: grant.id } })).status,
    ).toBe('REQUESTED');
    const ok = await decide(grant.id, approveData(30));
    expect(ok.status).toBe('APPROVED');
  });

  it('request fields are immutable: reason, duration, staff member, tenant', async () => {
    const grant = await requestGrant(staffCtx, tenantA, 30);
    for (const change of [
      { reason: 'a different reason' },
      { requestedDurationMinutes: 480 },
      { staffUserId: otherStaffUser },
    ]) {
      await expect(
        decide(grant.id, { ...approveData(30), ...change }),
        JSON.stringify(change),
      ).rejects.toThrow();
    }
    await expect(decide(grant.id, { reason: 'edited while pending' })).rejects.toThrow();
  });

  it('a requested grant can only be approved or denied, not revoked or expired', async () => {
    const grant = await requestGrant(staffCtx, tenantA, 30);
    for (const status of ['REVOKED', 'EXPIRED']) {
      await expect(decide(grant.id, { status, revokedAt: new Date() })).rejects.toThrow();
    }
    await expect(decide(grant.id, { allowWrite: true })).rejects.toThrow(); // no state change, still not allowed
    const denied = await decide(grant.id, {
      status: 'DENIED',
      decidedById: adminA,
      decidedAt: new Date(),
    });
    expect(denied.status).toBe('DENIED');
  });

  it('terminal states are frozen: a denied grant cannot be approved later', async () => {
    const grant = await requestGrant(staffCtx, tenantA, 30);
    await decide(grant.id, { status: 'DENIED', decidedById: adminA, decidedAt: new Date() });
    await expect(decide(grant.id, approveData(30))).rejects.toThrow();
    await expect(decide(grant.id, { status: 'REQUESTED' })).rejects.toThrow();
  });

  it('an approved grant can only be revoked or expired; window and scope are fixed', async () => {
    const grant = await requestGrant(staffCtx, tenantA, 30);
    await decide(grant.id, approveData(30));
    const later = new Date(Date.now() + 3_600_000);
    await expect(decide(grant.id, { expiresAt: later })).rejects.toThrow(); // extend the window
    await expect(decide(grant.id, { startsAt: new Date(0) })).rejects.toThrow();
    await expect(decide(grant.id, { allowWrite: true })).rejects.toThrow(); // widen the scope
    await expect(decide(grant.id, { status: 'DENIED' })).rejects.toThrow();
    await expect(decide(grant.id, { status: 'REQUESTED' })).rejects.toThrow();
    await expect(decide(grant.id, { status: 'REVOKED' })).rejects.toThrow(); // revoked_at required
    const revoked = await decide(grant.id, { status: 'REVOKED', revokedAt: new Date() });
    expect(revoked.status).toBe('REVOKED');
    // Frozen from here on.
    await expect(decide(grant.id, approveData(30))).rejects.toThrow();
    await expect(decide(grant.id, { status: 'APPROVED' })).rejects.toThrow();
  });

  it('the owner (migrations, maintenance) is not blocked by the guard', async () => {
    const grant = await requestGrant(staffCtx, tenantA, 30);
    await expect(
      owner.supportAccessGrant.update({
        where: { id: grant.id },
        data: { reason: 'maintenance fix' },
      }),
    ).resolves.toBeTruthy();
  });
});

describe('app_platform_tenant_audit (tenant ledger row written for staff)', () => {
  it("writes the requested event for the staff member's own grant, and nothing else", async () => {
    const grant = await requestGrant(staffCtx, tenantA);
    await withPlatform(staffCtx, (db) =>
      writeTenantAuditAsPlatform(db, staffCtx, {
        action: 'support_access.requested',
        tenantId: tenantA,
        grantId: grant.id,
        metadata: { durationMinutes: 60 },
      }),
    );
    const rows = await owner.auditEvent.findMany({
      where: { tenantId: tenantA, targetId: grant.id },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'support_access.requested',
      actorType: 'PLATFORM_STAFF',
      actorId: staffUser,
    });
  });

  it("refuses another staff member's grant, a grant of another tenant, a non-staff user and other actions", async () => {
    const grant = await requestGrant(staffCtx, tenantA);
    const call = (ctx: PlatformContext, tenantId: string, action: string) =>
      withPlatform(
        ctx,
        (db) =>
          db.$executeRaw`SELECT app_platform_tenant_audit(${tenantId}::uuid, ${action}, ${grant.id}::uuid, ${ctx.requestId}, ${ctx.ipHash}, '{}'::jsonb)`,
      );
    await expect(call(otherStaffCtx, tenantA, 'support_access.requested')).rejects.toThrow();
    await expect(call(staffCtx, tenantB, 'support_access.requested')).rejects.toThrow();
    await expect(call(outsiderCtx, tenantA, 'support_access.requested')).rejects.toThrow();
    for (const action of ['support_access.approved', 'membership.revoked', 'tenant.suspended']) {
      await expect(call(staffCtx, tenantA, action), action).rejects.toThrow();
    }
    expect(await owner.auditEvent.count({ where: { tenantId: tenantA, targetId: grant.id } })).toBe(
      0,
    );
  });

  it('the application and auth roles cannot execute it', async () => {
    const grant = await requestGrant(staffCtx, tenantA);
    await expect(
      withTenant(
        ctxA,
        (db) =>
          db.$executeRaw`SELECT app_platform_tenant_audit(${tenantA}::uuid, 'support_access.requested', ${grant.id}::uuid, null, null, '{}'::jsonb)`,
      ),
    ).rejects.toThrow(/permission denied/i);
  });
});

describe('narrowed privileges', () => {
  it.each([
    ['dpdp_app', 'entitlement_overrides', 'INSERT', false],
    ['dpdp_app', 'entitlement_overrides', 'UPDATE', false],
    ['dpdp_app', 'entitlement_overrides', 'DELETE', false],
    ['dpdp_app', 'entitlement_overrides', 'SELECT', true],
    ['dpdp_app', 'subscriptions', 'UPDATE', false],
    ['dpdp_app', 'subscriptions', 'DELETE', false],
    ['dpdp_app', 'subscriptions', 'INSERT', true],
    ['dpdp_app', 'support_access_grants', 'INSERT', false],
    ['dpdp_app', 'support_access_grants', 'DELETE', false],
    ['dpdp_app', 'support_access_grants', 'UPDATE', true],
    ['dpdp_platform', 'support_access_grants', 'UPDATE', false],
    ['dpdp_platform', 'support_access_grants', 'DELETE', false],
    ['dpdp_platform', 'support_access_grants', 'INSERT', true],
    ['dpdp_platform', 'entitlement_overrides', 'DELETE', true],
    ['dpdp_platform', 'audit_events', 'SELECT', false],
    ['dpdp_platform', 'audit_events', 'INSERT', false],
    ['dpdp_platform', 'platform_audit_events', 'UPDATE', false],
    ['dpdp_platform', 'platform_audit_events', 'DELETE', false],
  ])('%s %s %s -> %s', async (role, table, privilege, expected) => {
    const [row] = await owner.$queryRaw<{ ok: boolean }[]>`
      SELECT has_table_privilege(${role}, ${`public.${table}`}, ${privilege}) AS ok`;
    expect(row!.ok).toBe(expected);
  });
});
