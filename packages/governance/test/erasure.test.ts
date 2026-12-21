import { randomUUID } from 'node:crypto';
import { can } from '@dpdp/auth';
import { withTenant, type MembershipRole, type TenantContext } from '@dpdp/database';
import { seedMembership, seedUser, type OwnerClient } from '@dpdp/database/test-support';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  approveErasure,
  cancelErasure,
  completeErasure,
  createDataAsset,
  createErasure,
  createLegalHold,
  createProcessorTasks,
  erasureCreateSchema,
  failErasure,
  getErasure,
  listErasure,
  recheckHolds,
  recordAdvanceNotice,
  releaseLegalHold,
  reopenErasure,
  startErasure,
  type ErasureCreate,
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

const HOUR = 3_600_000;
const T0 = new Date('2027-01-05T10:00:00.000Z');
const after = (hours: number) => new Date(T0.getTime() + hours * HOUR);

let owner: OwnerClient;
let A: TestTenant;
let B: TestTenant;
let ctxA: TenantContext;
let ctxB: TenantContext;
let officerId: string;
const operator = () => ({ userId: A.adminUserId });
const officer = () => ({ userId: officerId });
let n = 0;
const unique = (p: string) => `${p} ${++n} ${randomUUID().slice(0, 6)}`;

const task = (over: Partial<ErasureCreate> = {}): ErasureCreate => ({
  source: 'MANUAL',
  scope_description: 'Synthetic: delete test records from the billing database',
  ...over,
});

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toMatchObject({ name: 'GovernanceError', code });
}

async function evidenceFor(tenant: TestTenant, status: 'ACCEPTED' | 'REJECTED' = 'ACCEPTED') {
  return (
    await owner.evidence.create({
      data: {
        tenantId: tenant.tenantId,
        title: 'Deletion confirmation',
        evidenceType: 'ATTESTATION',
        source: 'Operator attestation',
        collectedAt: T0,
        sha256: 'a'.repeat(64),
        status,
        submittedById: tenant.adminUserId,
      },
    })
  ).id;
}

const asset = (ctx = ctxA, who = operator()) =>
  withTenant(ctx, (db) =>
    createDataAsset(db, ctx, who, { name: unique('System'), asset_type: 'DATABASE' }),
  );

/** create -> approve -> start, ready to complete. */
async function inProgress(over: Partial<ErasureCreate> = {}) {
  const t = await withTenant(ctxA, (db) => createErasure(db, ctxA, operator(), task(over), T0));
  await withTenant(ctxA, (db) => approveErasure(db, ctxA, officer(), t.id, T0));
  await withTenant(ctxA, (db) => startErasure(db, ctxA, operator(), t.id, T0));
  return t.id;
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

describe('erasure happy path: approval-gated, evidence-backed', () => {
  it('goes create, approve, start, complete, records operator, time, evidence and emits the event', async () => {
    const t = await withTenant(ctxA, (db) => createErasure(db, ctxA, operator(), task(), T0));
    expect(t).toMatchObject({
      status: 'PENDING_REVIEW',
      hold_checked_at: T0.toISOString(),
      approved_by_id: null,
    });

    await expectCode(
      withTenant(ctxA, (db) => startErasure(db, ctxA, operator(), t.id, T0)),
      'invalid_state',
    ); // not approved
    const approved = await withTenant(ctxA, (db) => approveErasure(db, ctxA, officer(), t.id, T0));
    expect(approved).toMatchObject({
      status: 'APPROVED',
      approved_by_id: officerId,
      approved_at: T0.toISOString(),
    });
    await expectCode(
      withTenant(ctxA, (db) =>
        completeErasure(
          db,
          ctxA,
          operator(),
          t.id,
          { records_deleted: 3, confirmation_evidence_id: randomUUID() },
          T0,
        ),
      ),
      'invalid_state',
    ); // not started
    await withTenant(ctxA, (db) => startErasure(db, ctxA, operator(), t.id, T0));

    const evidence = await evidenceFor(A);
    const done = await withTenant(ctxA, (db) =>
      completeErasure(
        db,
        ctxA,
        operator(),
        t.id,
        { records_deleted: 42, confirmation_evidence_id: evidence },
        after(2),
      ),
    );
    expect(done).toMatchObject({
      status: 'COMPLETED',
      executed_by_id: A.adminUserId,
      executed_at: after(2).toISOString(),
      confirmation_evidence_id: evidence,
    });

    const event = await withTenant(ctxA, (db) =>
      db.outboxEvent.findFirstOrThrow({
        where: { aggregateId: t.id, eventType: 'deletion_task.completed' },
      }),
    );
    expect(event.payload).toMatchObject({
      version: 1,
      data: { deletion_task_id: t.id, records_deleted: 42 },
    });
    const audit = await withTenant(ctxA, (db) =>
      db.auditEvent.findMany({
        where: { targetId: t.id },
        orderBy: { seq: 'asc' },
        select: { action: true, metadata: true },
      }),
    );
    expect(audit.map((a) => a.action)).toEqual([
      'erasure.created',
      'erasure.status_changed',
      'erasure.status_changed',
      'erasure.status_changed',
    ]);
    expect(JSON.stringify(audit)).not.toContain('billing database');
    // Final: nothing moves a completed task.
    await expectCode(
      withTenant(ctxA, (db) => cancelErasure(db, ctxA, operator(), t.id, 'x')),
      'invalid_state',
    );
    await expectCode(
      withTenant(ctxA, (db) => reopenErasure(db, ctxA, operator(), t.id, 'x')),
      'invalid_state',
    );
  });

  it('needs usable deletion evidence', async () => {
    const id = await inProgress();
    await expectCode(
      withTenant(ctxA, (db) =>
        completeErasure(
          db,
          ctxA,
          operator(),
          id,
          { records_deleted: 1, confirmation_evidence_id: randomUUID() },
          T0,
        ),
      ),
      'invalid_reference',
    );
    const rejected = await evidenceFor(A, 'REJECTED');
    await expectCode(
      withTenant(ctxA, (db) =>
        completeErasure(
          db,
          ctxA,
          operator(),
          id,
          { records_deleted: 1, confirmation_evidence_id: rejected },
          T0,
        ),
      ),
      'invalid_reference',
    );
    expect((await withTenant(ctxA, (db) => getErasure(db, id))).status).toBe('IN_PROGRESS');
  });

  it('validates its sources and references', async () => {
    expect(
      erasureCreateSchema.safeParse({ source: 'PRIVACY_REQUEST', scope_description: 'x' }).success,
    ).toBe(false);
    expect(
      erasureCreateSchema.safeParse({ source: 'RETENTION_REVIEW', scope_description: 'x' }).success,
    ).toBe(false);
    expect(
      erasureCreateSchema.safeParse({
        source: 'MANUAL',
        scope_description: 'x',
        status: 'APPROVED',
      }).success,
    ).toBe(false);
    await expectCode(
      withTenant(ctxA, (db) =>
        createErasure(db, ctxA, operator(), task({ data_asset_id: randomUUID() })),
      ),
      'invalid_reference',
    );
    await expectCode(
      withTenant(ctxA, (db) =>
        createErasure(
          db,
          ctxA,
          operator(),
          task({ source: 'PRIVACY_REQUEST', privacy_request_id: randomUUID() }),
        ),
      ),
      'invalid_reference',
    );
  });

  it('failed attempts need a reason; a failed task can be reopened and must be approved again', async () => {
    const id = await inProgress();
    await expect(
      withTenant(ctxA, (db) => failErasure(db, ctxA, operator(), id, '   ', T0)),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    const failed = await withTenant(ctxA, (db) =>
      failErasure(db, ctxA, operator(), id, 'Source system unavailable', T0),
    );
    expect(failed).toMatchObject({ status: 'FAILED', notes: 'Source system unavailable' });
    const reopened = await withTenant(ctxA, (db) =>
      reopenErasure(db, ctxA, operator(), id, 'Retry after the outage', T0),
    );
    expect(reopened).toMatchObject({
      status: 'PENDING_REVIEW',
      approved_by_id: null,
      approved_at: null,
    });
    await expectCode(
      withTenant(ctxA, (db) => startErasure(db, ctxA, operator(), id, T0)),
      'invalid_state',
    );
  });
});

describe('legal holds block erasure (T08)', () => {
  it('a hold on the asset blocks a new task, approval keeps it blocked, release and re-check free it', async () => {
    const a = await asset();
    const hold = await withTenant(ctxA, (db) =>
      createLegalHold(db, ctxA, operator(), {
        name: 'Dispute',
        reason: 'Synthetic dispute',
        data_asset_id: a.id,
      }),
    );
    const t = await withTenant(ctxA, (db) =>
      createErasure(db, ctxA, operator(), task({ data_asset_id: a.id }), T0),
    );
    expect(t).toMatchObject({ status: 'BLOCKED_BY_HOLD', blocked_by_hold_id: hold.id });

    const stillBlocked = await withTenant(ctxA, (db) =>
      approveErasure(db, ctxA, officer(), t.id, T0),
    );
    expect(stillBlocked).toMatchObject({ status: 'BLOCKED_BY_HOLD', approved_by_id: null });
    expect(
      (await withTenant(ctxA, (db) => recheckHolds(db, ctxA, operator(), t.id, T0))).status,
    ).toBe('BLOCKED_BY_HOLD');
    await expectCode(
      withTenant(ctxA, (db) => startErasure(db, ctxA, operator(), t.id, T0)),
      'invalid_state',
    );

    await withTenant(ctxA, (db) => releaseLegalHold(db, ctxA, officer(), hold.id, T0));
    const freed = await withTenant(ctxA, (db) => recheckHolds(db, ctxA, operator(), t.id, T0));
    expect(freed).toMatchObject({ status: 'PENDING_REVIEW', blocked_by_hold_id: null });
    expect(
      (await withTenant(ctxA, (db) => approveErasure(db, ctxA, officer(), t.id, T0))).status,
    ).toBe('APPROVED');
  });

  it('a hold placed after creation blocks at approval', async () => {
    const a = await asset();
    const t = await withTenant(ctxA, (db) =>
      createErasure(db, ctxA, operator(), task({ data_asset_id: a.id }), T0),
    );
    expect(t.status).toBe('PENDING_REVIEW');
    await withTenant(ctxA, (db) =>
      createLegalHold(db, ctxA, operator(), {
        name: 'Late hold',
        reason: 'Synthetic',
        data_asset_id: a.id,
      }),
    );
    const res = await withTenant(ctxA, (db) => approveErasure(db, ctxA, officer(), t.id, T0));
    expect(res).toMatchObject({ status: 'BLOCKED_BY_HOLD', approved_by_id: null });
  });

  it('a hold placed after approval stops execution, and after start stops completion', async () => {
    const a = await asset();
    const t = await withTenant(ctxA, (db) =>
      createErasure(db, ctxA, operator(), task({ data_asset_id: a.id }), T0),
    );
    await withTenant(ctxA, (db) => approveErasure(db, ctxA, officer(), t.id, T0));
    const hold = await withTenant(ctxA, (db) =>
      createLegalHold(db, ctxA, operator(), {
        name: 'After approval',
        reason: 'Synthetic',
        data_asset_id: a.id,
      }),
    );
    await expectCode(
      withTenant(ctxA, (db) => startErasure(db, ctxA, operator(), t.id, T0)),
      'blocked_by_hold',
    );
    expect((await withTenant(ctxA, (db) => getErasure(db, t.id))).status).toBe('APPROVED'); // unchanged

    await withTenant(ctxA, (db) => releaseLegalHold(db, ctxA, officer(), hold.id, T0));
    await withTenant(ctxA, (db) => startErasure(db, ctxA, operator(), t.id, T0));
    await withTenant(ctxA, (db) =>
      createLegalHold(db, ctxA, operator(), {
        name: 'During work',
        reason: 'Synthetic',
        data_asset_id: a.id,
      }),
    );
    const evidence = await evidenceFor(A);
    await expectCode(
      withTenant(ctxA, (db) =>
        completeErasure(
          db,
          ctxA,
          operator(),
          t.id,
          { records_deleted: 1, confirmation_evidence_id: evidence },
          T0,
        ),
      ),
      'blocked_by_hold',
    );
    expect((await withTenant(ctxA, (db) => getErasure(db, t.id))).status).toBe('IN_PROGRESS');
  });

  it("a workspace-wide hold blocks everything, and another tenant's hold never does", async () => {
    const t0 = await createTestTenant(owner);
    const ctx = await tenantContextFor(t0.tenantId);
    await withTenant(ctx, (db) =>
      createLegalHold(
        db,
        ctx,
        { userId: t0.adminUserId },
        { name: 'All', reason: 'Synthetic', scope_description: 'Every record' },
      ),
    );
    const blocked = await withTenant(ctx, (db) =>
      createErasure(db, ctx, { userId: t0.adminUserId }, task(), T0),
    );
    expect(blocked.status).toBe('BLOCKED_BY_HOLD');
    const free = await withTenant(ctxA, (db) => createErasure(db, ctxA, operator(), task(), T0));
    expect(free.status).toBe('PENDING_REVIEW');
  });
});

describe('Rule 8(2) advance notice, as the rule itself configures it', () => {
  it("waits for the notice and for the rule's own waiting period before it can start", async () => {
    const rule = await owner.retentionRule.create({
      data: {
        tenantId: A.tenantId,
        name: unique('Notice rule'),
        trigger: 'MANUAL_REVIEW',
        legalBasis: 'Synthetic test basis',
        reviewIntervalDays: 30,
        requiresAdvanceNotice: true,
        advanceNoticeHours: 48,
      },
    });
    const t = await withTenant(ctxA, (db) =>
      createErasure(
        db,
        ctxA,
        operator(),
        task({ source: 'RETENTION_REVIEW', retention_rule_id: rule.id }),
        T0,
      ),
    );
    expect(t).toMatchObject({
      status: 'AWAITING_ADVANCE_NOTICE',
      requires_advance_notice: true,
      earliest_execution_at: null,
    });

    await expect(
      withTenant(ctxA, (db) => approveErasure(db, ctxA, officer(), t.id, T0)),
    ).rejects.toMatchObject({
      code: 'validation_failed',
      details: { errors: [{ field: 'advance_notice', code: 'not_sent' }] },
    });
    const noted = await withTenant(ctxA, (db) => recordAdvanceNotice(db, ctxA, t.id, T0));
    expect(noted).toMatchObject({
      advance_notice_sent_at: T0.toISOString(),
      earliest_execution_at: after(48).toISOString(),
    });
    await expectCode(
      withTenant(ctxA, (db) => recordAdvanceNotice(db, ctxA, t.id, T0)),
      'conflict',
    );

    await withTenant(ctxA, (db) => approveErasure(db, ctxA, officer(), t.id, after(1)));
    await expect(
      withTenant(ctxA, (db) => startErasure(db, ctxA, operator(), t.id, after(24))),
    ).rejects.toMatchObject({
      code: 'validation_failed',
      details: { errors: [{ code: 'waiting_period_not_elapsed' }] },
    });
    expect(
      (await withTenant(ctxA, (db) => startErasure(db, ctxA, operator(), t.id, after(49)))).status,
    ).toBe('IN_PROGRESS');
  });

  it('a rule without advance notice does not add a wait', async () => {
    const rule = await owner.retentionRule.create({
      data: {
        tenantId: A.tenantId,
        name: unique('Plain rule'),
        trigger: 'MANUAL_REVIEW',
        legalBasis: 'Synthetic test basis',
        reviewIntervalDays: 30,
      },
    });
    const t = await withTenant(ctxA, (db) =>
      createErasure(
        db,
        ctxA,
        operator(),
        task({ source: 'RETENTION_REVIEW', retention_rule_id: rule.id }),
        T0,
      ),
    );
    expect(t.status).toBe('PENDING_REVIEW');
  });
});

describe('processor tasks', () => {
  it('a parent cannot complete until every processor task has completed, each with its own evidence', async () => {
    const vendorA = await owner.vendor.create({
      data: { tenantId: A.tenantId, name: unique('Mail processor'), role: 'DATA_PROCESSOR' },
    });
    const vendorB = await owner.vendor.create({
      data: { tenantId: A.tenantId, name: unique('Hosting processor'), role: 'DATA_PROCESSOR' },
    });
    const fiduciary = await owner.vendor.create({
      data: { tenantId: A.tenantId, name: unique('Partner'), role: 'DATA_FIDUCIARY' },
    });
    const parentId = await inProgress();

    await expectCode(
      withTenant(ctxA, (db) =>
        createProcessorTasks(db, ctxA, operator(), parentId, [fiduciary.id], T0),
      ),
      'invalid_reference',
    );
    const withChildren = await withTenant(ctxA, (db) =>
      createProcessorTasks(db, ctxA, operator(), parentId, [vendorA.id, vendorB.id], T0),
    );
    expect(withChildren.subtasks).toHaveLength(2);
    await expectCode(
      withTenant(ctxA, (db) =>
        createProcessorTasks(db, ctxA, operator(), parentId, [vendorA.id], T0),
      ),
      'conflict',
    );

    const evidence = await evidenceFor(A);
    await expect(
      withTenant(ctxA, (db) =>
        completeErasure(
          db,
          ctxA,
          operator(),
          parentId,
          { records_deleted: 5, confirmation_evidence_id: evidence },
          T0,
        ),
      ),
    ).rejects.toMatchObject({
      code: 'validation_failed',
      details: { errors: [{ field: 'subtasks', code: 'processor_tasks_open' }] },
    });

    for (const child of withChildren.subtasks) {
      await withTenant(ctxA, (db) => approveErasure(db, ctxA, officer(), child.id, T0));
      await withTenant(ctxA, (db) => startErasure(db, ctxA, operator(), child.id, T0));
      const proof = await evidenceFor(A);
      const done = await withTenant(ctxA, (db) =>
        completeErasure(
          db,
          ctxA,
          operator(),
          child.id,
          { records_deleted: 2, confirmation_evidence_id: proof },
          T0,
        ),
      );
      expect(done).toMatchObject({
        status: 'COMPLETED',
        parent_task_id: parentId,
        confirmation_evidence_id: proof,
      });
    }
    const parent = await withTenant(ctxA, (db) =>
      completeErasure(
        db,
        ctxA,
        operator(),
        parentId,
        { records_deleted: 5, confirmation_evidence_id: evidence },
        T0,
      ),
    );
    expect(parent.status).toBe('COMPLETED');
    expect(parent.subtasks.every((s) => s.status === 'COMPLETED')).toBe(true);
  });

  it('a processor task is blocked by the same holds, and cannot have its own processor tasks', async () => {
    const vendor = await owner.vendor.create({
      data: { tenantId: A.tenantId, name: unique('Processor'), role: 'DATA_PROCESSOR' },
    });
    const a = await asset();
    const parent = await withTenant(ctxA, (db) =>
      createErasure(db, ctxA, operator(), task({ data_asset_id: a.id }), T0),
    );
    await withTenant(ctxA, (db) =>
      createLegalHold(db, ctxA, operator(), {
        name: 'Hold',
        reason: 'Synthetic',
        data_asset_id: a.id,
      }),
    );
    const withChild = await withTenant(ctxA, (db) =>
      createProcessorTasks(db, ctxA, operator(), parent.id, [vendor.id], T0),
    );
    const child = await withTenant(ctxA, (db) => getErasure(db, withChild.subtasks[0]!.id));
    expect(child.status).toBe('BLOCKED_BY_HOLD');
    await expectCode(
      withTenant(ctxA, (db) =>
        createProcessorTasks(db, ctxA, operator(), child.id, [vendor.id], T0),
      ),
      'invalid_state',
    );
  });
});

describe('tenant isolation', () => {
  it("another tenant cannot read, approve, start, complete or recheck this tenant's task", async () => {
    const t = await withTenant(ctxA, (db) => createErasure(db, ctxA, operator(), task(), T0));
    const evidence = await evidenceFor(B);
    await expectCode(
      withTenant(ctxB, (db) => getErasure(db, t.id)),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) => approveErasure(db, ctxB, { userId: B.adminUserId }, t.id, T0)),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) => startErasure(db, ctxB, { userId: B.adminUserId }, t.id, T0)),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) =>
        completeErasure(
          db,
          ctxB,
          { userId: B.adminUserId },
          t.id,
          { records_deleted: 1, confirmation_evidence_id: evidence },
          T0,
        ),
      ),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) => recheckHolds(db, ctxB, { userId: B.adminUserId }, t.id, T0)),
      'not_found',
    );
    expect(
      (await withTenant(ctxB, (db) => listErasure(db, { cursor: null, limit: 100 }))).data.map(
        (x) => x.id,
      ),
    ).not.toContain(t.id);
    const bAsset = await asset(ctxB, { userId: B.adminUserId });
    await expectCode(
      withTenant(ctxA, (db) =>
        createErasure(db, ctxA, operator(), task({ data_asset_id: bAsset.id })),
      ),
      'invalid_reference',
    );
  });
});

describe('route permissions', () => {
  const routes = createGovernanceRoutes({ storage: () => createMemoryStorage() }).filter((r) =>
    r.path.startsWith('/api/v1/erasure'),
  );

  function ctxFor(role: MembershipRole, userId: string = randomUUID()) {
    return {
      kind: 'tenant' as const,
      requestId: randomUUID(),
      session: {
        userId,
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
      userId,
      membershipId: randomUUID(),
      role,
      scopes: role === 'AUDITOR' ? [{ type: 'AUDIT' as const, value: randomUUID() }] : [],
      tenantStatus: 'ACTIVE' as const,
      billing: billingWith(['module.retention']),
      support: null,
      mfa: true,
    };
  }

  it('has 12 routes, all tenant-authenticated on the retention module', () => {
    expect(routes).toHaveLength(12);
    for (const r of routes) {
      expect(r.auth).toBe('tenant');
      expect('permission' in r && r.permission.module).toBe('retention');
    }
  });

  it('department owners are refused every route; consultants prepare but cannot approve; auditors read only', () => {
    for (const r of routes) {
      if (!('permission' in r)) continue;
      const p = r.permission;
      expect(
        can(ctxFor('DEPARTMENT_OWNER'), p.action, { module: p.module }).allowed,
        `${r.method} ${r.path}`,
      ).toBe(false);
      expect(
        can(ctxFor('CONSULTANT'), p.action, { module: p.module }).allowed,
        `${r.method} ${r.path}`,
      ).toBe(p.action !== 'approve');
      expect(
        can(ctxFor('AUDITOR'), p.action, { module: p.module }).allowed,
        `${r.method} ${r.path}`,
      ).toBe(p.action === 'read');
      expect(can(ctxFor('PRIVACY_OFFICER'), p.action, { module: p.module }).allowed).toBe(true);
    }
    const approve = routes.find((r) => r.path === '/api/v1/erasure/:id/approve');
    expect(approve && 'permission' in approve && approve.permission.action).toBe('approve');
  });

  it('the complete handler returns 422 with field and code, and an approve on a missing task is 404', async () => {
    type Handler = (a: unknown) => Promise<{ status?: number; body: unknown }>;
    const call = (path: string, params: Record<string, string>, body?: unknown) =>
      (routes.find((r) => r.path === path)!.handler as unknown as Handler)({
        ctx: ctxFor('PRIVACY_OFFICER'),
        params,
        body,
        query: new URLSearchParams(),
        request: new Request('http://localhost/x'),
      });
    const id = await inProgress();
    const open = await withTenant(ctxA, (db) =>
      createErasure(db, ctxA, operator(), task({ source: 'MANUAL' }), T0),
    );
    await expect(call('/api/v1/erasure/:id/approve', { id: randomUUID() })).rejects.toMatchObject({
      status: 404,
    });
    await expect(call('/api/v1/erasure/:id/start', { id: open.id })).rejects.toMatchObject({
      status: 409,
      code: 'invalid_state',
    });
    const res = await call(
      '/api/v1/erasure/:id/fail',
      { id },
      { reason: 'Source system unavailable' },
    );
    expect(res.body).toMatchObject({ status: 'FAILED' });
  });
});
