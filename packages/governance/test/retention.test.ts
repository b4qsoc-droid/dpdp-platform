import { randomUUID } from 'node:crypto';
import { can } from '@dpdp/auth';
import { withTenant, type MembershipRole, type TenantContext } from '@dpdp/database';
import { seedMembership, seedUser, type OwnerClient } from '@dpdp/database/test-support';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  approveRetentionRule,
  createDataAsset,
  createLegalHold,
  createRetentionRule,
  findBlockingHolds,
  getRetentionRule,
  legalHoldCreateSchema,
  listLegalHolds,
  recordRetentionReview,
  releaseLegalHold,
  retentionViolations,
  runRetentionReviewJob,
  updateRetentionRule,
  type RetentionCreate,
} from '../src/index.js';
import { createGovernanceRoutes } from '../src/routes.js';
import {
  createTestTenant,
  ownerClient,
  tenantContextFor,
  type TestTenant,
} from './support/fixtures.js';
import { createMemoryStorage } from './support/memory-storage.js';
import { billingWith } from './support/billing.js';

const DAY = 86_400_000;
const T0 = new Date('2027-01-05T10:00:00.000Z');
const at = (days: number) => new Date(T0.getTime() + days * DAY);

let owner: OwnerClient;
let A: TestTenant;
let B: TestTenant;
let ctxA: TenantContext;
let ctxB: TenantContext;
let officerId: string;
const admin = () => ({ userId: A.adminUserId });
const officer = () => ({ userId: officerId });
let n = 0;
const unique = (p: string) => `${p} ${++n} ${randomUUID().slice(0, 6)}`;

function rule(over: Partial<RetentionCreate> = {}): RetentionCreate {
  return {
    name: unique('Customer records'),
    trigger: 'CONTRACT_END',
    retention_period_days: 365,
    legal_basis: 'Synthetic test basis: contract terms',
    requires_advance_notice: false,
    review_interval_days: 30,
    ...over,
  };
}

async function approvedRule(
  over: Partial<RetentionCreate> = {},
  ctx = ctxA,
  who = officer(),
  when = T0,
) {
  const r = await withTenant(ctx, (db) => createRetentionRule(db, ctx, rule(over)));
  return withTenant(ctx, (db) => approveRetentionRule(db, ctx, who, r.id, when));
}

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toMatchObject({ name: 'GovernanceError', code });
}

beforeAll(async () => {
  owner = ownerClient();
  A = await createTestTenant(owner);
  B = await createTestTenant(owner);
  ctxA = await tenantContextFor(A.tenantId);
  ctxB = await tenantContextFor(B.tenantId);
  const o = await seedUser(owner);
  await seedMembership(owner, A.tenantId, o.id, 'PRIVACY_OFFICER');
  officerId = o.id;
});

afterAll(async () => {
  await owner.$disconnect();
});

describe('retention rules', () => {
  it('retentionViolations names every broken rule', () => {
    const ok = {
      retention_period_days: 30,
      review_interval_days: null,
      requires_advance_notice: false,
      advance_notice_hours: null,
    };
    expect(retentionViolations(ok)).toEqual([]);
    expect(retentionViolations({ ...ok, retention_period_days: null })).toEqual([
      { field: 'retention_period_days', code: 'period_or_review_interval_required' },
    ]);
    expect(retentionViolations({ ...ok, requires_advance_notice: true })).toEqual([
      { field: 'advance_notice_hours', code: 'required_for_advance_notice' },
    ]);
    expect(retentionViolations({ ...ok, advance_notice_hours: 48 })).toEqual([
      { field: 'advance_notice_hours', code: 'not_allowed_without_advance_notice' },
    ]);
  });

  it('creates a rule with its own legal basis and no built-in period, and audits it', async () => {
    const r = await withTenant(ctxA, (db) =>
      createRetentionRule(
        db,
        ctxA,
        rule({ requires_advance_notice: true, advance_notice_hours: 48 }),
      ),
    );
    expect(r).toMatchObject({
      trigger: 'CONTRACT_END',
      requires_advance_notice: true,
      advance_notice_hours: 48,
      approved_at: null,
      next_review_due_at: null,
      last_reviewed_at: null,
    });
    const audit = await withTenant(ctxA, (db) =>
      db.auditEvent.findFirstOrThrow({
        where: { targetId: r.id },
        select: { action: true, metadata: true },
      }),
    );
    expect(audit).toEqual({
      action: 'retention_rule.created',
      metadata: { trigger: 'CONTRACT_END', advance_notice: true },
    });
    expect(JSON.stringify(audit)).not.toContain('Synthetic test basis');
  });

  it('refuses a rule with no period or review interval, and a duplicate name', async () => {
    await expect(
      withTenant(ctxA, (db) =>
        createRetentionRule(
          db,
          ctxA,
          rule({ retention_period_days: null, review_interval_days: null }),
        ),
      ),
    ).rejects.toMatchObject({
      code: 'validation_failed',
      details: { errors: [{ code: 'period_or_review_interval_required' }] },
    });
    const name = unique('Dup');
    await withTenant(ctxA, (db) => createRetentionRule(db, ctxA, rule({ name })));
    await expectCode(
      withTenant(ctxA, (db) => createRetentionRule(db, ctxA, rule({ name }))),
      'conflict',
    );
  });

  it('approval: once, by a person, active rules only; editing the content clears it', async () => {
    const r = await withTenant(ctxA, (db) => createRetentionRule(db, ctxA, rule()));
    const approved = await withTenant(ctxA, (db) =>
      approveRetentionRule(db, ctxA, officer(), r.id, T0),
    );
    expect(approved).toMatchObject({
      approved_by_id: officerId,
      approved_at: T0.toISOString(),
      next_review_due_at: at(30).toISOString(),
    });
    await expectCode(
      withTenant(ctxA, (db) => approveRetentionRule(db, ctxA, officer(), r.id, T0)),
      'invalid_state',
    );

    const toggled = await withTenant(ctxA, (db) =>
      updateRetentionRule(db, ctxA, r.id, { is_active: false }),
    );
    expect(toggled).toMatchObject({
      is_active: false,
      approved_by_id: officerId,
      next_review_due_at: null,
    });
    await withTenant(ctxA, (db) => updateRetentionRule(db, ctxA, r.id, { is_active: true }));

    const edited = await withTenant(ctxA, (db) =>
      updateRetentionRule(db, ctxA, r.id, { retention_period_days: 400 }),
    );
    expect(edited).toMatchObject({
      retention_period_days: 400,
      approved_by_id: null,
      approved_at: null,
    });
    const audit = await withTenant(ctxA, (db) =>
      db.auditEvent.findFirstOrThrow({
        where: { targetId: r.id, action: 'retention_rule.updated' },
        orderBy: { seq: 'desc' },
        select: { metadata: true },
      }),
    );
    expect(audit.metadata).toEqual({ field_count: 1, approval_reset: true });

    await withTenant(ctxA, (db) => updateRetentionRule(db, ctxA, r.id, { is_active: false }));
    await expectCode(
      withTenant(ctxA, (db) => approveRetentionRule(db, ctxA, officer(), r.id, T0)),
      'invalid_state',
    );
  });

  it('an edit cannot break the rules', async () => {
    const r = await withTenant(ctxA, (db) =>
      createRetentionRule(db, ctxA, rule({ review_interval_days: null })),
    );
    await expectCode(
      withTenant(ctxA, (db) =>
        updateRetentionRule(db, ctxA, r.id, { retention_period_days: null }),
      ),
      'validation_failed',
    );
    await expectCode(
      withTenant(ctxA, (db) =>
        updateRetentionRule(db, ctxA, r.id, { requires_advance_notice: true }),
      ),
      'validation_failed',
    );
  });

  it("another tenant cannot read, edit, approve or review this tenant's rule", async () => {
    const r = await approvedRule();
    await expectCode(
      withTenant(ctxB, (db) => getRetentionRule(db, r.id)),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) => updateRetentionRule(db, ctxB, r.id, { name: 'x' })),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) => approveRetentionRule(db, ctxB, { userId: B.adminUserId }, r.id)),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) => recordRetentionReview(db, ctxB, { userId: B.adminUserId }, r.id)),
      'not_found',
    );
  });
});

describe('review scheduler: review tasks only', () => {
  it('creates one task when a review is due, none before, and none while one is open', async () => {
    const t = await createTestTenant(owner);
    const ctx = await tenantContextFor(t.tenantId);
    const o = await seedUser(owner);
    await seedMembership(owner, t.tenantId, o.id, 'PRIVACY_OFFICER');
    const r = await approvedRule({ review_interval_days: 30 }, ctx, { userId: o.id });
    const payload = { tenantId: t.tenantId, requestId: null, triggeredBy: null };

    expect(await runRetentionReviewJob(payload, at(29))).toEqual({ tasks_created: 0 });
    expect(await runRetentionReviewJob(payload, at(31))).toEqual({ tasks_created: 1 });
    expect(await runRetentionReviewJob(payload, at(32))).toEqual({ tasks_created: 0 }); // already open

    const tasks = await withTenant(ctx, (db) =>
      db.task.findMany({
        where: { sourceId: r.id },
        select: { title: true, status: true, dueAt: true, sourceType: true, assigneeUserId: true },
      }),
    );
    expect(tasks).toEqual([
      {
        title: expect.stringContaining('Review retention rule'),
        status: 'OPEN',
        dueAt: at(30),
        sourceType: 'retention_rule',
        assigneeUserId: null,
      },
    ]);
  });

  it('after a recorded review the next one is due one interval later', async () => {
    const t = await createTestTenant(owner);
    const ctx = await tenantContextFor(t.tenantId);
    const o = await seedUser(owner);
    await seedMembership(owner, t.tenantId, o.id, 'PRIVACY_OFFICER');
    const r = await approvedRule({ review_interval_days: 30 }, ctx, { userId: o.id });
    const payload = { tenantId: t.tenantId, requestId: null, triggeredBy: null };
    await runRetentionReviewJob(payload, at(31));
    const reviewed = await withTenant(ctx, (db) =>
      recordRetentionReview(db, ctx, { userId: o.id }, r.id, at(31)),
    );
    expect(reviewed).toMatchObject({
      last_reviewed_at: at(31).toISOString(),
      next_review_due_at: at(61).toISOString(),
    });
    expect(await runRetentionReviewJob(payload, at(60))).toEqual({ tasks_created: 0 });
    expect(await runRetentionReviewJob(payload, at(62))).toEqual({ tasks_created: 1 });
    const done = await withTenant(ctx, (db) =>
      db.task.count({ where: { sourceId: r.id, status: 'DONE' } }),
    );
    expect(done).toBe(1);
  });

  it('ignores unapproved, inactive and interval-less rules, and cannot review an unapproved rule', async () => {
    const t = await createTestTenant(owner);
    const ctx = await tenantContextFor(t.tenantId);
    const o = await seedUser(owner);
    await seedMembership(owner, t.tenantId, o.id, 'PRIVACY_OFFICER');
    const unapproved = await withTenant(ctx, (db) => createRetentionRule(db, ctx, rule()));
    const inactive = await approvedRule({}, ctx, { userId: o.id });
    await withTenant(ctx, (db) => updateRetentionRule(db, ctx, inactive.id, { is_active: false }));
    await approvedRule({ review_interval_days: null }, ctx, { userId: o.id });
    expect(
      await runRetentionReviewJob(
        { tenantId: t.tenantId, requestId: null, triggeredBy: null },
        at(400),
      ),
    ).toEqual({ tasks_created: 0 });
    await expectCode(
      withTenant(ctx, (db) => recordRetentionReview(db, ctx, { userId: o.id }, unapproved.id)),
      'invalid_state',
    );
  });

  it('never deletes or schedules deletion: no data changes and no erasure work', async () => {
    const t = await createTestTenant(owner);
    const ctx = await tenantContextFor(t.tenantId);
    const o = await seedUser(owner);
    await seedMembership(owner, t.tenantId, o.id, 'PRIVACY_OFFICER');
    await approvedRule({ review_interval_days: 1, retention_period_days: 1 }, ctx, {
      userId: o.id,
    });
    const asset = await withTenant(ctx, (db) =>
      createDataAsset(
        db,
        ctx,
        { userId: t.adminUserId },
        { name: 'Billing DB', asset_type: 'DATABASE' },
      ),
    );
    await runRetentionReviewJob(
      { tenantId: t.tenantId, requestId: null, triggeredBy: null },
      at(3650),
    );
    const after = await withTenant(ctx, async (db) => ({
      deletions: await db.deletionTask.count(),
      asset: await db.dataAsset.findFirst({ where: { id: asset.id }, select: { status: true } }),
      assets: await db.dataAsset.count(),
    }));
    expect(after).toEqual({ deletions: 0, asset: { status: 'ACTIVE' }, assets: 1 });
  });

  it('does not create tasks in another tenant', async () => {
    await approvedRule({ review_interval_days: 30 });
    expect(
      await runRetentionReviewJob(
        { tenantId: B.tenantId, requestId: null, triggeredBy: null },
        at(100),
      ),
    ).toEqual({ tasks_created: 0 });
  });
});

describe('legal holds', () => {
  it('needs a scope, and refuses references to another tenant', async () => {
    expect(legalHoldCreateSchema.safeParse({ name: 'Hold', reason: 'Litigation' }).success).toBe(
      false,
    );
    expect(
      legalHoldCreateSchema.safeParse({
        name: 'Hold',
        reason: 'Litigation',
        scope_description: 'All billing records',
      }).success,
    ).toBe(true);
    const assetB = await withTenant(ctxB, (db) =>
      createDataAsset(
        db,
        ctxB,
        { userId: B.adminUserId },
        { name: unique('B asset'), asset_type: 'OTHER' },
      ),
    );
    await expectCode(
      withTenant(ctxA, (db) =>
        createLegalHold(db, ctxA, admin(), { name: 'x', reason: 'y', data_asset_id: assetB.id }),
      ),
      'invalid_reference',
    );
  });

  it('blocks deletion within its scope only, and stops blocking once released', async () => {
    const t = await createTestTenant(owner);
    const ctx = await tenantContextFor(t.tenantId);
    const actor = { userId: t.adminUserId };
    const held = await withTenant(ctx, (db) =>
      createDataAsset(db, ctx, actor, { name: 'Held system', asset_type: 'DATABASE' }),
    );
    const free = await withTenant(ctx, (db) =>
      createDataAsset(db, ctx, actor, { name: 'Free system', asset_type: 'DATABASE' }),
    );
    const subject = await owner.subject.create({
      data: { tenantId: t.tenantId, refType: 'EMAIL', refHash: randomUUID() },
    });
    const otherSubject = await owner.subject.create({
      data: { tenantId: t.tenantId, refType: 'EMAIL', refHash: randomUUID() },
    });

    const assetHold = await withTenant(ctx, (db) =>
      createLegalHold(db, ctx, actor, {
        name: 'Asset hold',
        reason: 'Synthetic dispute',
        data_asset_id: held.id,
      }),
    );
    const subjectHold = await withTenant(ctx, (db) =>
      createLegalHold(db, ctx, actor, {
        name: 'Subject hold',
        reason: 'Synthetic request',
        subject_id: subject.id,
      }),
    );

    const check = (scope: Parameters<typeof findBlockingHolds>[1]) =>
      withTenant(ctx, (db) => findBlockingHolds(db, scope));
    expect(await check({ dataAssetId: held.id })).toEqual([assetHold.id]);
    expect(await check({ dataAssetId: free.id })).toEqual([]);
    expect(await check({ subjectId: subject.id })).toEqual([subjectHold.id]);
    expect(await check({ subjectId: otherSubject.id })).toEqual([]);
    expect((await check({ dataAssetId: held.id, subjectId: subject.id })).sort()).toEqual(
      [assetHold.id, subjectHold.id].sort(),
    );

    const released = await withTenant(ctx, (db) =>
      releaseLegalHold(db, ctx, actor, assetHold.id, at(1)),
    );
    expect(released).toMatchObject({
      status: 'RELEASED',
      released_by_id: t.adminUserId,
      released_at: at(1).toISOString(),
    });
    expect(await check({ dataAssetId: held.id })).toEqual([]);
    await expectCode(
      withTenant(ctx, (db) => releaseLegalHold(db, ctx, actor, assetHold.id)),
      'invalid_state',
    );
    const audit = await withTenant(ctx, (db) =>
      db.auditEvent.findMany({
        where: { targetId: assetHold.id },
        orderBy: { seq: 'asc' },
        select: { action: true },
      }),
    );
    expect(audit.map((a) => a.action)).toEqual(['legal_hold.created', 'legal_hold.released']);
  });

  it('a workspace-wide hold blocks everything, and another tenant is never blocked', async () => {
    const t = await createTestTenant(owner);
    const ctx = await tenantContextFor(t.tenantId);
    const hold = await withTenant(ctx, (db) =>
      createLegalHold(
        db,
        ctx,
        { userId: t.adminUserId },
        { name: 'All data', reason: 'Synthetic', scope_description: 'Every record' },
      ),
    );
    const asset = await withTenant(ctx, (db) =>
      createDataAsset(db, ctx, { userId: t.adminUserId }, { name: 'Any', asset_type: 'OTHER' }),
    );
    expect(await withTenant(ctx, (db) => findBlockingHolds(db, { dataAssetId: asset.id }))).toEqual(
      [hold.id],
    );
    expect(
      await withTenant(ctxB, (db) => findBlockingHolds(db, { dataAssetId: asset.id })),
    ).toEqual([]);
    expect(
      (await withTenant(ctxB, (db) => listLegalHolds(db, { cursor: null, limit: 100 }))).data.map(
        (h) => h.id,
      ),
    ).not.toContain(hold.id);
  });
});

describe('route permissions', () => {
  const routes = createGovernanceRoutes({ storage: () => createMemoryStorage() }).filter((r) =>
    /^\/api\/v1\/(retention|legal-holds)/.test(r.path),
  );

  function ctxFor(role: MembershipRole) {
    return {
      kind: 'tenant' as const,
      requestId: randomUUID(),
      session: {
        userId: randomUUID(),
        sessionId: randomUUID(),
        sessionToken: 't',
        email: 'x@example.test',
        emailVerified: true,
        twoFactorEnabled: true,
        mfa: true,
        activeTenantId: A.tenantId,
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 3_600_000),
      },
      db: ctxA,
      tenantId: A.tenantId,
      userId: randomUUID(),
      membershipId: randomUUID(),
      role,
      scopes: role === 'AUDITOR' ? [{ type: 'AUDIT' as const, value: randomUUID() }] : [],
      tenantStatus: 'ACTIVE' as const,
      billing: billingWith(['module.retention']),
      support: null,
      mfa: true,
    };
  }

  it('declares tenant auth and the retention module on all 10 routes', () => {
    expect(routes).toHaveLength(10);
    for (const r of routes) {
      expect(r.auth).toBe('tenant');
      expect('permission' in r && r.permission.module).toBe('retention');
    }
  });

  it('department owners are refused every rule and hold route; consultants cannot approve or release', () => {
    for (const r of routes) {
      if (!('permission' in r)) continue;
      const p = r.permission;
      expect(
        can(ctxFor('DEPARTMENT_OWNER'), p.action, { module: p.module }).allowed,
        `${r.method} ${r.path}`,
      ).toBe(false);
      const consultant = can(ctxFor('CONSULTANT'), p.action, { module: p.module }).allowed;
      expect(consultant, `${r.method} ${r.path}`).toBe(p.action !== 'approve');
      expect(can(ctxFor('PRIVACY_OFFICER'), p.action, { module: p.module }).allowed).toBe(true);
    }
  });

  it('auditors can read but not change', () => {
    for (const r of routes) {
      if (!('permission' in r)) continue;
      expect(
        can(ctxFor('AUDITOR'), r.permission.action, { module: 'retention' }).allowed,
        `${r.method} ${r.path}`,
      ).toBe(r.permission.action === 'read');
    }
  });
});
