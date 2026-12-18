/**
 * T10: the readiness side of `evidence.invalidated`. Real Postgres and BullMQ job arguments; the evidence
 * port is the in-memory fake (D3's real adapter replaces it later).
 */
import { InMemoryEvidencePort } from '@dpdp/compliance';
import type { OwnerClient } from '@dpdp/database/test-support';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PermanentJobError } from '../src/errors.js';
import { processEvent } from '../src/events.js';
import type { Queues } from '../src/queues.js';
import {
  clearPendingOutbox,
  emit,
  fakeJob,
  newTenant,
  ownerClient,
  seedAssessment,
  testEnv,
  testQueues,
  type TestTenant,
} from './support/helpers.js';

let owner: OwnerClient;
let queues: Queues;
const env = testEnv();
const evidence = new InMemoryEvidencePort();
const now = new Date('2026-12-18T10:00:00.000Z');

beforeAll(() => {
  owner = ownerClient();
  queues = testQueues(env);
});
afterAll(async () => {
  await queues.close();
  await clearPendingOutbox(owner);
  await owner.$disconnect();
});

async function setup(statuses: Parameters<typeof seedAssessment>[3]) {
  const tenant = await newTenant(owner);
  const a = await seedAssessment(owner, tenant.tenantId, tenant.adminId, statuses);
  for (const c of a.controls) {
    const row = await owner.control.findUniqueOrThrow({ where: { id: c.id } });
    // Controls that are VERIFIED keep valid evidence (the fake), except the ones a test invalidates.
    if (row.status === 'VERIFIED')
      evidence.link(tenant.tenantId, c.id, { evidenceId: randomUUID(), expiresAt: null });
  }
  return { tenant, a };
}

async function deliver(
  tenant: TestTenant,
  data: { evidence_id: string; reason: string; control_ids: string[] },
  eventId?: string,
) {
  const id =
    eventId ??
    (await emit(owner, tenant.tenantId, 'evidence.invalidated', data as never, {
      type: 'SYSTEM',
      id: null,
    }));
  // `emit` stores scalar data only; replace it with the real array payload.
  await owner.outboxEvent.update({
    where: { id },
    data: { payload: { version: 1, actor: { type: 'SYSTEM', id: null }, subject_ref: null, data } },
  });
  return {
    id,
    result: await processEvent(
      fakeJob(
        { tenantId: tenant.tenantId, outboxEventId: id, eventType: 'evidence.invalidated' },
        id,
      ) as never,
      env,
      queues,
      { evidence, now: () => now },
    ),
  };
}

const statusEvents = (controlId: string) =>
  owner.controlStatusEvent.findMany({ where: { controlId }, orderBy: { occurredAt: 'asc' } });

describe('evidence.invalidated', () => {
  it('EXPIRED: a VERIFIED control becomes EXPIRED with a status event, readiness is recomputed as a system snapshot', async () => {
    const { tenant, a } = await setup(['VERIFIED', 'VERIFIED', 'GAP']);
    const [target, other] = a.controls;
    evidence.unlinkAll(tenant.tenantId, target!.id); // the evidence really is gone
    const { id, result } = await deliver(tenant, {
      evidence_id: randomUUID(),
      reason: 'EXPIRED',
      control_ids: [target!.id],
    });
    expect(result.controlsMoved).toBe(1);

    expect((await owner.control.findUniqueOrThrow({ where: { id: target!.id } })).status).toBe(
      'EXPIRED',
    );
    expect((await owner.control.findUniqueOrThrow({ where: { id: other!.id } })).status).toBe(
      'VERIFIED',
    );
    const events = await statusEvents(target!.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      fromStatus: 'VERIFIED',
      toStatus: 'EXPIRED',
      actorType: 'SYSTEM',
      actorId: null,
      note: 'evidence_expired',
    });
    expect(await statusEvents(other!.id)).toHaveLength(0);

    // Readiness recomputed and stored: 1 of 3 verified, computed by the system, tied to this event.
    const snapshots = await owner.readinessResult.findMany({
      where: { tenantId: tenant.tenantId, details: { path: ['trigger_event_id'], equals: id } },
    });
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({
      verifiedCount: 1,
      applicableCount: 3,
      computedById: null,
    });
    const audit = await owner.auditEvent.findMany({
      where: { tenantId: tenant.tenantId, action: 'control.evidence_invalidated' },
    });
    expect(audit).toHaveLength(1);
  });

  it('REJECTED: the control goes back to IN_REVIEW', async () => {
    const { tenant, a } = await setup(['VERIFIED']);
    evidence.unlinkAll(tenant.tenantId, a.controls[0]!.id);
    await deliver(tenant, {
      evidence_id: randomUUID(),
      reason: 'REJECTED',
      control_ids: [a.controls[0]!.id],
    });
    expect(
      (await owner.control.findUniqueOrThrow({ where: { id: a.controls[0]!.id } })).status,
    ).toBe('IN_REVIEW');
    expect((await statusEvents(a.controls[0]!.id))[0]).toMatchObject({
      toStatus: 'IN_REVIEW',
      note: 'evidence_rejected',
    });
  });

  it('is idempotent: a second delivery adds no status event and no second snapshot', async () => {
    const { tenant, a } = await setup(['VERIFIED', 'GAP']);
    evidence.unlinkAll(tenant.tenantId, a.controls[0]!.id);
    const data = { evidence_id: randomUUID(), reason: 'EXPIRED', control_ids: [a.controls[0]!.id] };
    const first = await deliver(tenant, data);
    const second = await deliver(tenant, data, first.id);
    expect(second.result.controlsMoved).toBe(0);
    expect(await statusEvents(a.controls[0]!.id)).toHaveLength(1);
    expect(
      await owner.readinessResult.count({
        where: {
          tenantId: tenant.tenantId,
          details: { path: ['trigger_event_id'], equals: first.id },
        },
      }),
    ).toBe(1);
  });

  it('a control D3 already moved to IN_REVIEW is left alone, and readiness is still recomputed', async () => {
    const { tenant, a } = await setup(['IN_REVIEW', 'GAP']);
    const { id, result } = await deliver(tenant, {
      evidence_id: randomUUID(),
      reason: 'EXPIRED',
      control_ids: [a.controls[0]!.id],
    });
    expect(result.controlsMoved).toBe(0);
    expect(
      (await owner.control.findUniqueOrThrow({ where: { id: a.controls[0]!.id } })).status,
    ).toBe('IN_REVIEW');
    expect(await statusEvents(a.controls[0]!.id)).toHaveLength(0);
    expect(
      await owner.readinessResult.count({
        where: { tenantId: tenant.tenantId, details: { path: ['trigger_event_id'], equals: id } },
      }),
    ).toBe(1);
  });

  it("ignores another workspace's control ids (they are simply not found under this tenant)", async () => {
    const mine = await setup(['GAP']);
    const theirs = await setup(['VERIFIED']);
    evidence.unlinkAll(theirs.tenant.tenantId, theirs.a.controls[0]!.id);
    const { result } = await deliver(mine.tenant, {
      evidence_id: randomUUID(),
      reason: 'EXPIRED',
      control_ids: [theirs.a.controls[0]!.id],
    });
    expect(result.controlsMoved).toBe(0);
    expect(
      (await owner.control.findUniqueOrThrow({ where: { id: theirs.a.controls[0]!.id } })).status,
    ).toBe('VERIFIED');
    expect(await statusEvents(theirs.a.controls[0]!.id)).toHaveLength(0);
  });

  it('refuses a malformed payload for good (no retry)', async () => {
    const { tenant } = await setup(['GAP']);
    await expect(
      deliver(tenant, { evidence_id: 'not-a-uuid', reason: 'EXPIRED', control_ids: [] }),
    ).rejects.toBeInstanceOf(PermanentJobError);
  });
});
