/**
 * Database guarantees behind M33 and the PR 2 follow-up: the outbox can only be created by a tenant
 * and resolved through the relay functions, error columns hold codes, recipient addresses and reminder
 * candidates come out through narrow functions, platform staff write four whitelisted events, and a
 * tenant context can only start a TRIALING subscription on a trial plan. Synthetic data only.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  listReminderCandidates,
  resolveNotificationEmail,
  runOutboxRelayPass,
  withPlatform,
  withTenant,
  type PlatformContext,
  type TenantContext,
} from '../src/index.js';
import { mintPlatformContext, mintTenantContext } from '../src/internal.js';
import {
  auditSafeSuffix,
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
let adminB: string;
let ctxA: TenantContext;
let staffCtx: PlatformContext;
let staffId: string;
let trialPlanId: string;
let paidPlanId: string;

const tenantCtx = (tenantId: string, userId: string) =>
  mintTenantContext({
    tenantId,
    userId,
    actorType: 'USER',
    actorId: userId,
    source: 'session',
    requestId: randomUUID(),
    ipHash: 'a'.repeat(64),
    userAgentHash: null,
  });

beforeAll(async () => {
  owner = createOwnerClient(inject('dbUrls').owner);
  adminA = (await seedUser(owner)).id;
  adminB = (await seedUser(owner)).id;
  tenantA = (await seedTenant(owner, adminA)).id;
  tenantB = (await seedTenant(owner, adminB)).id;
  await seedMembership(owner, tenantA, adminA, 'CLIENT_ADMIN');
  await seedMembership(owner, tenantB, adminB, 'CLIENT_ADMIN');
  ctxA = tenantCtx(tenantA, adminA);
  staffId = (await seedUser(owner)).id;
  const staff = await seedPlatformStaff(owner, staffId, 'SUPPORT');
  staffCtx = mintPlatformContext({
    userId: staffId,
    staffId: staff.id,
    role: 'SUPPORT',
    requestId: randomUUID(),
    ipHash: 'b'.repeat(64),
  });
  const suffix = auditSafeSuffix();
  trialPlanId = (
    await owner.plan.create({
      data: {
        code: `TRIAL-${suffix}`,
        name: 'Trial (test)',
        isTrial: true,
        trialDays: 14,
        isActive: false,
      },
    })
  ).id;
  paidPlanId = (
    await owner.plan.create({
      data: { code: `PRO-${suffix}`, name: 'Professional (test)', isTrial: false, isActive: false },
    })
  ).id;
});

afterAll(async () => {
  await owner.$disconnect();
});

const outboxRow = (tenantId: string, eventType = 'tenant.created') =>
  owner.outboxEvent.create({
    data: {
      tenantId,
      eventType,
      aggregateType: 'tenant',
      aggregateId: randomUUID(),
      payload: { data: {} },
    },
    select: { id: true },
  });

describe('PR 2 follow-up: a tenant may only start a TRIALING subscription on a trial plan', () => {
  const insert = (planId: string, status: 'TRIALING' | 'ACTIVE') =>
    withTenant(ctxA, (db) =>
      db.subscription.create({
        data: {
          tenantId: tenantA,
          planId,
          status,
          startsAt: new Date(),
          trialEndsAt: new Date(Date.now() + 86_400_000),
        },
      }),
    );

  it('refuses an ACTIVE subscription on a PROFESSIONAL (paid) plan', async () => {
    await expect(insert(paidPlanId, 'ACTIVE')).rejects.toThrow(/row-level security|violates/i);
    expect(await owner.subscription.count({ where: { tenantId: tenantA } })).toBe(0);
  });

  it('refuses ACTIVE on a trial plan, and TRIALING on a paid plan', async () => {
    await expect(insert(trialPlanId, 'ACTIVE')).rejects.toThrow(/row-level security|violates/i);
    await expect(insert(paidPlanId, 'TRIALING')).rejects.toThrow(/row-level security|violates/i);
    expect(await owner.subscription.count({ where: { tenantId: tenantA } })).toBe(0);
  });

  it("refuses another tenant's id as well (tenant isolation still applies first)", async () => {
    await expect(
      withTenant(ctxA, (db) =>
        db.subscription.create({
          data: {
            tenantId: tenantB,
            planId: trialPlanId,
            status: 'TRIALING',
            startsAt: new Date(),
          },
        }),
      ),
    ).rejects.toThrow(/row-level security|violates/i);
  });

  it('allows TRIALING on a trial plan (what onboarding does)', async () => {
    const row = await insert(trialPlanId, 'TRIALING');
    expect(row.status).toBe('TRIALING');
  });

  it('platform staff are not bound by it (Super Admin activates paid plans)', async () => {
    const row = await withPlatform(staffCtx, (db) =>
      db.subscription.create({
        data: {
          tenantId: tenantB,
          planId: paidPlanId,
          status: 'ACTIVE',
          startsAt: new Date(),
          currentPeriodEnd: new Date(Date.now() + 86_400_000),
        },
      }),
    );
    expect(row.status).toBe('ACTIVE');
  });
});

describe('outbox: created by a tenant, resolved only through the relay functions', () => {
  it('dpdp_app can insert and read its own events but never update or delete them', async () => {
    const created = await withTenant(ctxA, (db) =>
      db.outboxEvent.create({
        data: {
          tenantId: tenantA,
          eventType: 'tenant.created',
          aggregateType: 'tenant',
          aggregateId: randomUUID(),
          payload: {},
        },
        select: { id: true },
      }),
    );
    expect(
      await withTenant(ctxA, (db) => db.outboxEvent.findUnique({ where: { id: created.id } })),
    ).not.toBeNull();
    await expect(
      withTenant(ctxA, (db) =>
        db.outboxEvent.update({ where: { id: created.id }, data: { dispatchedAt: new Date() } }),
      ),
    ).rejects.toThrow(/permission denied/i);
    await expect(
      withTenant(ctxA, (db) => db.outboxEvent.deleteMany({ where: { id: created.id } })),
    ).rejects.toThrow(/permission denied/i);
  });

  it('error columns accept a code and reject text, so an address cannot be stored', async () => {
    const { id } = await outboxRow(tenantA);
    for (const bad of ['redis said no for a@example.test', 'has space', 'UPPER', 'x'.repeat(65)]) {
      await expect(
        owner.outboxEvent.update({ where: { id }, data: { lastError: bad } }),
        bad,
      ).rejects.toThrow();
    }
    await expect(
      owner.outboxEvent.update({ where: { id }, data: { lastError: 'queue_unavailable' } }),
    ).resolves.toBeTruthy();
    const n = await owner.notification.create({
      data: {
        tenantId: tenantA,
        channel: 'EMAIL',
        templateKey: 'x',
        subjectLine: 'x',
        dedupeKey: `t:${randomUUID()}`,
      },
    });
    await expect(
      owner.notification.update({ where: { id: n.id }, data: { lastError: 'a@example.test' } }),
    ).rejects.toThrow();
    await expect(
      owner.notification.update({ where: { id: n.id }, data: { lastError: 'smtp_rejected' } }),
    ).resolves.toBeTruthy();
    const run = await owner.jobRun.create({
      data: { tenantId: tenantA, queue: 'q', jobName: 'j', jobId: randomUUID() },
    });
    await expect(
      owner.jobRun.update({ where: { id: run.id }, data: { error: 'Some message' } }),
    ).rejects.toThrow();
  });

  it('an event is never both dispatched and dead-lettered', async () => {
    const { id } = await outboxRow(tenantA);
    await expect(
      owner.outboxEvent.update({
        where: { id },
        data: { dispatchedAt: new Date(), deadLetteredAt: new Date() },
      }),
    ).rejects.toThrow();
  });

  it('claim returns ids only and holds each event for one relay at a time (SKIP LOCKED)', async () => {
    const mine = [await outboxRow(tenantA), await outboxRow(tenantB), await outboxRow(tenantA)].map(
      (r) => r.id,
    );
    const common = { batchSize: 500, maxAttempts: 3, baseDelayMs: 1000, maxDelayMs: 8000 };

    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    let aSeen: string[] = [];
    let aStarted!: () => void;
    const started = new Promise<void>((r) => (aStarted = r));
    const relayA = runOutboxRelayPass({
      ...common,
      publish: async (e) => {
        aSeen.push(e.id);
        aStarted();
        await hold; // keeps A's transaction (and its row locks) open
      },
    });
    await started;
    const bSeen: string[] = [];
    await runOutboxRelayPass({ ...common, publish: async (e) => void bSeen.push(e.id) });
    release();
    await relayA;

    expect(aSeen.filter((id) => mine.includes(id)).length).toBe(3); // A claimed all of mine first
    expect(bSeen.filter((id) => aSeen.includes(id))).toEqual([]); // B got none of A's
    aSeen = [];
  });

  it('resolve refuses an unknown outcome and never reopens a dispatched event', async () => {
    const { id } = await outboxRow(tenantA);
    await runOutboxRelayPass({
      batchSize: 500,
      maxAttempts: 3,
      baseDelayMs: 1,
      maxDelayMs: 1,
      publish: async () => undefined,
    });
    const done = await owner.outboxEvent.findUniqueOrThrow({ where: { id } });
    expect(done.dispatchedAt).not.toBeNull();
    await owner.$executeRaw`SELECT app_outbox_resolve(${id}::uuid, 'dead', 'late_failure', NULL)`;
    const after = await owner.outboxEvent.findUniqueOrThrow({ where: { id } });
    expect(after).toMatchObject({ deadLetteredAt: null, attempts: done.attempts }); // untouched
    await expect(
      owner.$executeRaw`SELECT app_outbox_resolve(${id}::uuid, 'nonsense', NULL, NULL)`,
    ).rejects.toThrow();
  });

  it('only dpdp_app may call the relay functions', async () => {
    await expect(
      withPlatform(staffCtx, (db) => db.$queryRaw`SELECT * FROM app_outbox_claim(10)`),
    ).rejects.toThrow(/permission denied/i);
    const [row] = await owner.$queryRaw<{ ok: boolean }[]>`
      SELECT has_function_privilege('dpdp_auth', 'app_outbox_claim(integer)', 'EXECUTE') AS ok`;
    expect(row!.ok).toBe(false);
  });
});

describe('app_notification_email: the one way to get an address, for the current tenant only', () => {
  it("returns an active member's address, nothing for other tenants, revoked members or strangers", async () => {
    const member = (await seedUser(owner)).id;
    const m = await seedMembership(owner, tenantA, member, 'AUDITOR');
    const email = (await owner.user.findUniqueOrThrow({ where: { id: member } })).email;
    expect(await withTenant(ctxA, (db) => resolveNotificationEmail(db, tenantA, member))).toBe(
      email,
    );
    // The same user asked for from tenant B's context: not a member there.
    expect(
      await withTenant(tenantCtx(tenantB, adminB), (db) =>
        resolveNotificationEmail(db, tenantB, member),
      ),
    ).toBeNull();
    // A tenant id other than the current one is refused.
    expect(
      await withTenant(ctxA, (db) => resolveNotificationEmail(db, tenantB, adminB)),
    ).toBeNull();
    // A user who belongs nowhere.
    expect(
      await withTenant(ctxA, (db) => resolveNotificationEmail(db, tenantA, randomUUID())),
    ).toBeNull();
    // Revoked.
    await owner.membership.update({
      where: { id: m.id },
      data: { status: 'REVOKED', revokedAt: new Date() },
    });
    expect(
      await withTenant(ctxA, (db) => resolveNotificationEmail(db, tenantA, member)),
    ).toBeNull();
  });

  it("returns a staff member's address only while a grant exists in that tenant", async () => {
    expect(
      await withTenant(ctxA, (db) => resolveNotificationEmail(db, tenantA, staffId)),
    ).toBeNull();
    await owner.supportAccessGrant.create({
      data: {
        tenantId: tenantA,
        staffUserId: staffId,
        reason: 'synthetic reason text',
        requestedDurationMinutes: 30,
      },
    });
    const email = (await owner.user.findUniqueOrThrow({ where: { id: staffId } })).email;
    expect(await withTenant(ctxA, (db) => resolveNotificationEmail(db, tenantA, staffId))).toBe(
      email,
    );
    expect(
      await withTenant(tenantCtx(tenantB, adminB), (db) =>
        resolveNotificationEmail(db, tenantB, staffId),
      ),
    ).toBeNull();
  });
});

describe('app_reminder_candidates', () => {
  it('lists trials ending inside the window and requests about to lapse, never closed tenants', async () => {
    const t = (await seedTenant(owner, adminA)).id;
    const closed = (await seedTenant(owner, adminA, 'CLOSED')).id;
    const soon = new Date(Date.now() + 24 * 3_600_000);
    const sub = await owner.subscription.create({
      data: {
        tenantId: t,
        planId: trialPlanId,
        status: 'TRIALING',
        startsAt: new Date(),
        trialEndsAt: soon,
      },
    });
    await owner.subscription.create({
      data: {
        tenantId: closed,
        planId: trialPlanId,
        status: 'TRIALING',
        startsAt: new Date(),
        trialEndsAt: soon,
      },
    });
    const grant = await owner.supportAccessGrant.create({
      data: {
        tenantId: t,
        staffUserId: staffId,
        reason: 'synthetic reason text',
        requestedDurationMinutes: 30,
        requestedAt: new Date(Date.now() - 20 * 3_600_000),
      },
    });
    const found = await listReminderCandidates(new Date(), {
      trialWindowHours: 72,
      requestTtlHours: 24,
      requestWindowHours: 6,
    });
    const mine = found.filter((c) => c.tenantId === t);
    expect(mine.map((c) => [c.kind, c.itemId]).sort()).toEqual(
      [
        ['support_request_lapsing', grant.id],
        ['trial_ending', sub.id],
      ].sort(),
    );
    expect(found.some((c) => c.tenantId === closed)).toBe(false);
  });
});

describe('app_platform_outbox: four whitelisted events for platform staff', () => {
  const write = (
    ctx: PlatformContext,
    tenantId: string,
    type: string,
    aggregate: string = randomUUID(),
  ) =>
    withPlatform(
      ctx,
      (db) =>
        db.$executeRaw`SELECT app_platform_outbox(${tenantId}::uuid, ${type}, 'tenant', ${aggregate}::uuid, 1::integer, ${'{"tenant_id":"x"}'}::jsonb)`,
    );

  it('writes tenant.suspended with the staff member as actor, and no other event types', async () => {
    const before = await owner.outboxEvent.count({ where: { tenantId: tenantA } });
    await write(staffCtx, tenantA, 'tenant.suspended');
    const row = await owner.outboxEvent.findFirstOrThrow({
      where: { tenantId: tenantA, eventType: 'tenant.suspended' },
      orderBy: { id: 'desc' },
    });
    expect(row.payload).toMatchObject({
      version: 1,
      actor: { type: 'PLATFORM_STAFF', id: staffId },
      subject_ref: null,
    });
    for (const type of [
      'consent.withdrawn',
      'support_access.approved',
      'tenant.created',
      'invitation.created',
    ]) {
      await expect(write(staffCtx, tenantA, type), type).rejects.toThrow(
        /may not be written|permission/i,
      );
    }
    expect(await owner.outboxEvent.count({ where: { tenantId: tenantA } })).toBe(before + 1);
  });

  it("refuses a user who is not active staff, an unknown tenant, and a support request for someone else's grant", async () => {
    const stranger = mintPlatformContext({
      userId: adminA,
      staffId: randomUUID(),
      role: 'SUPPORT',
      requestId: null,
      ipHash: null,
    });
    await expect(write(stranger, tenantA, 'tenant.suspended')).rejects.toThrow(/staff required/i);
    await expect(write(staffCtx, randomUUID(), 'tenant.suspended')).rejects.toThrow(
      /unknown tenant/i,
    );
    await expect(
      write(staffCtx, tenantA, 'support_access.requested', randomUUID()),
    ).rejects.toThrow(/unknown support access grant/i);
    const grant = await owner.supportAccessGrant.create({
      data: {
        tenantId: tenantA,
        staffUserId: staffId,
        reason: 'synthetic reason text',
        requestedDurationMinutes: 30,
      },
    });
    await expect(write(staffCtx, tenantB, 'support_access.requested', grant.id)).rejects.toThrow(
      /unknown support access grant/i,
    );
    await expect(
      write(staffCtx, tenantA, 'support_access.requested', grant.id),
    ).resolves.toBeDefined();
  });

  it('the application role cannot call it', async () => {
    await expect(
      withTenant(
        ctxA,
        (db) =>
          db.$executeRaw`SELECT app_platform_outbox(${tenantA}::uuid, 'tenant.suspended', 'tenant', ${randomUUID()}::uuid, 1::integer, '{}'::jsonb)`,
      ),
    ).rejects.toThrow(/permission denied/i);
  });
});
