/**
 * T08: the hand-off of an approved D2 erasure request to D3's erasure tasks. Real Postgres; the event is
 * stored in the outbox exactly as D2 writes it (`privacy_request.erasure_approved`) and handed to
 * `processEvent` as a BullMQ job would be. No deletion happens anywhere: the platform only tracks the work.
 */
import type { OwnerClient } from '@dpdp/database/test-support';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PermanentJobError } from '../src/errors.js';
import { processEvent } from '../src/events.js';
import type { Queues } from '../src/queues.js';
import {
  captureLogs,
  clearPendingOutbox,
  emit,
  fakeJob,
  newTenant,
  ownerClient,
  testEnv,
  testQueues,
  type TestTenant,
} from './support/helpers.js';

const EVENT = 'privacy_request.erasure_approved';
const env = testEnv();
const now = new Date('2026-12-23T10:00:00.000Z');
let owner: OwnerClient;
let queues: Queues;

beforeAll(() => {
  owner = ownerClient();
  queues = testQueues(env);
});
afterAll(async () => {
  await queues.close();
  await clearPendingOutbox(owner);
  await owner.$disconnect();
});

async function subject(tenant: TestTenant) {
  return owner.subject.create({
    data: { tenantId: tenant.tenantId, refType: 'TEST', refHash: randomUUID() },
    select: { id: true },
  });
}

/** A synthetic erasure request about `subjectId`, in the given state. */
async function request(
  tenant: TestTenant,
  subjectId: string | null,
  status: 'IN_PROGRESS' | 'ACTION_APPROVED' = 'ACTION_APPROVED',
  type: 'ERASURE' | 'ACCESS' = 'ERASURE',
) {
  return owner.privacyRequest.create({
    data: {
      tenantId: tenant.tenantId,
      reference: `PR-TEST-${randomUUID().slice(0, 8)}`,
      type,
      status,
      channel: 'API',
      subjectId,
    },
    select: { id: true },
  });
}

/** The event as D2 writes it, delivered to the consumer under `tenant` (the outbox row's tenant). */
async function deliver(
  tenant: TestTenant,
  data: Record<string, string | null>,
  eventId?: string,
): Promise<{ id: string; result: Awaited<ReturnType<typeof processEvent>> }> {
  const id =
    eventId ??
    (await emit(owner, tenant.tenantId, EVENT, data, { type: 'USER', id: tenant.adminId }));
  const result = await processEvent(
    fakeJob({ tenantId: tenant.tenantId, outboxEventId: id, eventType: EVENT }, id) as never,
    env,
    queues,
    { now: () => now },
  );
  return { id, result };
}

const tasksFor = (tenantId: string) => owner.deletionTask.findMany({ where: { tenantId } });

describe('privacy_request.erasure_approved -> erasure task', () => {
  it('creates one task from an approved request: source, ids, pending review, audited with ids only', async () => {
    const tenant = await newTenant(owner);
    const other = await newTenant(owner);
    const s = await subject(tenant);
    const r = await request(tenant, s.id);

    // A tenant id in the event body is ignored: the tenant is the outbox row's.
    const { result } = await deliver(tenant, {
      case_id: r.id,
      case_type: 'ERASURE',
      subject_id: s.id,
      tenant_id: other.tenantId,
    });

    expect(result.erasure?.created).toBe(true);
    const tasks = await tasksFor(tenant.tenantId);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      id: result.erasure!.erasureTaskId,
      source: 'PRIVACY_REQUEST',
      status: 'PENDING_REVIEW',
      privacyRequestId: r.id,
      sourceRequestId: r.id,
      subjectId: s.id,
      parentTaskId: null,
      executedAt: null,
      approvedAt: null,
    });
    expect(tasks[0]!.scopeDescription).toBe(`Erasure approved for privacy request ${r.id}`);
    expect(await tasksFor(other.tenantId)).toHaveLength(0);

    const audit = await owner.auditEvent.findMany({
      where: { tenantId: tenant.tenantId, action: 'erasure.created' },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]!.targetId).toBe(tasks[0]!.id);
    expect(audit[0]!.metadata).toEqual({ source: 'PRIVACY_REQUEST', privacy_request_id: r.id });
  });

  it('is idempotent: the same event twice, and a second event for the same request, leave one task', async () => {
    const tenant = await newTenant(owner);
    const s = await subject(tenant);
    const r = await request(tenant, s.id);
    const data = { case_id: r.id, case_type: 'ERASURE', subject_id: s.id };

    const first = await deliver(tenant, data);
    const again = await deliver(tenant, data, first.id); // BullMQ redelivery of the same event
    const second = await deliver(tenant, data); // a different event for the same request

    expect(first.result.erasure?.created).toBe(true);
    expect(again.result.erasure).toMatchObject({
      created: false,
      erasureTaskId: first.result.erasure!.erasureTaskId,
    });
    expect(second.result.erasure?.created).toBe(false);
    expect(await tasksFor(tenant.tenantId)).toHaveLength(1);
    expect(
      await owner.auditEvent.count({
        where: { tenantId: tenant.tenantId, action: 'erasure.created' },
      }),
    ).toBe(1);
  });

  it('the database refuses a second parent task for one request, and allows processor child tasks', async () => {
    const tenant = await newTenant(owner);
    const s = await subject(tenant);
    const r = await request(tenant, s.id);
    const { result } = await deliver(tenant, {
      case_id: r.id,
      case_type: 'ERASURE',
      subject_id: s.id,
    });
    const base = {
      tenantId: tenant.tenantId,
      source: 'PRIVACY_REQUEST' as const,
      privacyRequestId: r.id,
      subjectId: s.id,
      scopeDescription: 'duplicate',
    };
    await expect(
      owner.deletionTask.create({ data: { ...base, sourceRequestId: r.id } }),
    ).rejects.toThrow();
    // A child task carries the request id but not the idempotency key.
    const vendor = await owner.vendor.create({
      data: {
        tenantId: tenant.tenantId,
        name: `TEST-Vendor-${randomUUID().slice(0, 6)}`,
        role: 'DATA_PROCESSOR',
      },
      select: { id: true },
    });
    await expect(
      owner.deletionTask.create({
        data: {
          ...base,
          parentTaskId: result.erasure!.erasureTaskId,
          vendorId: vendor.id,
        },
      }),
    ).resolves.toBeTruthy();
  });

  it('a staff-intake request with no consent subject creates one task with no subject; a redelivery adds none', async () => {
    const tenant = await newTenant(owner);
    const r = await request(tenant, null);
    const data = { case_id: r.id, case_type: 'ERASURE', subject_id: null };

    const first = await deliver(tenant, data);
    const again = await deliver(tenant, data, first.id);
    const second = await deliver(tenant, data);

    expect(first.result.erasure?.created).toBe(true);
    expect(again.result.erasure?.created).toBe(false);
    expect(second.result.erasure?.created).toBe(false);
    const tasks = await tasksFor(tenant.tenantId);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      source: 'PRIVACY_REQUEST',
      status: 'PENDING_REVIEW',
      privacyRequestId: r.id,
      sourceRequestId: r.id,
      subjectId: null,
      executedAt: null,
    });
  });

  it('a workspace-wide hold still blocks a task with no subject', async () => {
    const tenant = await newTenant(owner);
    const r = await request(tenant, null);
    await owner.legalHold.create({
      data: {
        tenantId: tenant.tenantId,
        name: 'TEST-Workspace-Hold',
        reason: 'Synthetic dispute',
        createdById: tenant.adminId,
      },
    });
    const { result } = await deliver(tenant, {
      case_id: r.id,
      case_type: 'ERASURE',
      subject_id: null,
    });
    expect(
      (await owner.deletionTask.findUniqueOrThrow({ where: { id: result.erasure!.erasureTaskId } }))
        .status,
    ).toBe('BLOCKED_BY_HOLD');
  });

  it('a hold on the subject blocks the task: it is created BLOCKED_BY_HOLD, never approved', async () => {
    const tenant = await newTenant(owner);
    const s = await subject(tenant);
    const r = await request(tenant, s.id);
    const hold = await owner.legalHold.create({
      data: {
        tenantId: tenant.tenantId,
        name: 'TEST-Hold',
        reason: 'Synthetic dispute',
        subjectId: s.id,
        createdById: tenant.adminId,
      },
      select: { id: true },
    });

    const { result } = await deliver(tenant, {
      case_id: r.id,
      case_type: 'ERASURE',
      subject_id: s.id,
    });

    const task = await owner.deletionTask.findUniqueOrThrow({
      where: { id: result.erasure!.erasureTaskId },
    });
    expect(task).toMatchObject({
      status: 'BLOCKED_BY_HOLD',
      blockedByHoldId: hold.id,
      approvedAt: null,
      executedAt: null,
    });
  });

  it('a hold on another subject does not block it', async () => {
    const tenant = await newTenant(owner);
    const s = await subject(tenant);
    const heldElsewhere = await subject(tenant);
    await owner.legalHold.create({
      data: {
        tenantId: tenant.tenantId,
        name: 'TEST-Other-Hold',
        reason: 'Synthetic dispute',
        subjectId: heldElsewhere.id,
        createdById: tenant.adminId,
      },
    });
    const r = await request(tenant, s.id);
    const { result } = await deliver(tenant, {
      case_id: r.id,
      case_type: 'ERASURE',
      subject_id: s.id,
    });
    expect(
      (await owner.deletionTask.findUniqueOrThrow({ where: { id: result.erasure!.erasureTaskId } }))
        .status,
    ).toBe('PENDING_REVIEW');
  });
});

describe('fails closed: nothing is created, the job fails with a code, the failure is recorded', () => {
  async function expectRejected(
    tenant: TestTenant,
    data: Record<string, string | null>,
    code: string,
  ): Promise<string> {
    const logs = captureLogs();
    try {
      const id = await emit(owner, tenant.tenantId, EVENT, data, {
        type: 'USER',
        id: tenant.adminId,
      });
      await expect(deliver(tenant, data, id)).rejects.toMatchObject({
        name: PermanentJobError.name,
        code,
      });
      expect(await tasksFor(tenant.tenantId)).toHaveLength(0);
      const run = await owner.jobRun.findFirst({ where: { tenantId: tenant.tenantId, jobId: id } });
      expect(run).toMatchObject({ status: 'FAILED', error: code });
      // Logged, with the code and ids only.
      const line = logs.lines.find((l) => l.includes('erasure_handoff_rejected'));
      expect(line).toBeDefined();
      expect(line).toContain(code);
      return id;
    } finally {
      logs.stop();
    }
  }

  it('an unapproved request creates nothing', async () => {
    const tenant = await newTenant(owner);
    const s = await subject(tenant);
    const r = await request(tenant, s.id, 'IN_PROGRESS');
    await expectRejected(
      tenant,
      { case_id: r.id, case_type: 'ERASURE', subject_id: s.id },
      'request_not_approved',
    );
  });

  it("another workspace's request is denied: a cross-tenant event creates nothing in either tenant", async () => {
    const a = await newTenant(owner);
    const b = await newTenant(owner);
    const s = await subject(a);
    const r = await request(a, s.id);
    // The event row belongs to B but names A's request and A's subject.
    await expectRejected(
      b,
      { case_id: r.id, case_type: 'ERASURE', subject_id: s.id },
      'request_not_found',
    );
    expect(await tasksFor(a.tenantId)).toHaveLength(0);
  });

  it('a request of another type, or about another subject, is refused', async () => {
    const tenant = await newTenant(owner);
    const s = await subject(tenant);
    const t = await subject(tenant);
    const access = await request(tenant, s.id, 'ACTION_APPROVED', 'ACCESS');
    await expectRejected(
      tenant,
      { case_id: access.id, case_type: 'ERASURE', subject_id: s.id },
      'request_mismatch',
    );
    const erasure = await request(tenant, s.id);
    await expectRejected(
      tenant,
      { case_id: erasure.id, case_type: 'ERASURE', subject_id: t.id },
      'request_mismatch',
    );
  });

  it('a null subject in the event while the request has one is refused, and the other way round', async () => {
    const tenant = await newTenant(owner);
    const s = await subject(tenant);
    const withSubject = await request(tenant, s.id);
    await expectRejected(
      tenant,
      { case_id: withSubject.id, case_type: 'ERASURE', subject_id: null },
      'request_mismatch',
    );
    const withoutSubject = await request(tenant, null);
    await expectRejected(
      tenant,
      { case_id: withoutSubject.id, case_type: 'ERASURE', subject_id: s.id },
      'request_mismatch',
    );
  });

  it("an event naming another workspace's subject is refused", async () => {
    const tenant = await newTenant(owner);
    const other = await newTenant(owner);
    const foreign = await subject(other);
    // The request names a subject of another workspace: the foreign key forbids it, so build the mismatch the
    // way a bad event would: the event names the foreign subject, the request names none.
    const r = await request(tenant, null);
    await expectRejected(
      tenant,
      { case_id: r.id, case_type: 'ERASURE', subject_id: foreign.id },
      'request_mismatch',
    );
  });

  it('a malformed event is refused (missing subject, wrong type, bad ids)', async () => {
    const tenant = await newTenant(owner);
    const s = await subject(tenant);
    const r = await request(tenant, s.id);
    // The subject key must be present: a uuid, or null.
    await expectRejected(tenant, { case_id: r.id, case_type: 'ERASURE' }, 'invalid_event');
    await expectRejected(
      tenant,
      { case_id: r.id, case_type: 'ACCESS', subject_id: s.id },
      'invalid_event',
    );
    await expectRejected(
      tenant,
      { case_id: 'not-a-uuid', case_type: 'ERASURE', subject_id: s.id },
      'invalid_event',
    );
  });

  it('an unknown request id is refused', async () => {
    const tenant = await newTenant(owner);
    const s = await subject(tenant);
    await expectRejected(
      tenant,
      { case_id: randomUUID(), case_type: 'ERASURE', subject_id: s.id },
      'request_not_found',
    );
  });
});
