/**
 * Outbox relay: exactly-once enqueue under parallel relays, retry with exponential backoff,
 * dead-lettering, job_runs. Real Postgres (dpdp_app + definer functions) and real BullMQ/Redis.
 */
import type { ClaimedOutboxEvent } from '@dpdp/database';
import type { OwnerClient } from '@dpdp/database/test-support';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { WorkerEnv } from '../src/env.js';
import { bullPublisher, relayOnce } from '../src/relay.js';
import type { Queues } from '../src/queues.js';
import {
  clearPendingOutbox,
  emit,
  newTenant,
  ownerClient,
  testEnv,
  testQueues,
  type TestTenant,
} from './support/helpers.js';

let owner: OwnerClient;
let env: WorkerEnv;
let queues: Queues;
let tenantA: TestTenant;
let tenantB: TestTenant;

beforeAll(async () => {
  owner = ownerClient();
  env = testEnv();
  queues = testQueues(env);
  tenantA = await newTenant(owner);
  tenantB = await newTenant(owner);
});

// Start every test from an empty outbox: other test files leave pending events behind, and the relay
// claims the oldest first. Assertions below still look only at the ids each test created.
beforeEach(async () => {
  await clearPendingOutbox(owner);
});

afterAll(async () => {
  await clearPendingOutbox(owner);
  await queues.close();
  await owner.$disconnect();
});

/** Drains the relay: passes until nothing is left to claim. */
async function drain(publish: (e: ClaimedOutboxEvent) => Promise<void>, now?: () => Date) {
  for (let i = 0; i < 100; i++) {
    const r = await relayOnce(env, publish, now);
    if (r.claimed === 0) return;
  }
  throw new Error('relay did not drain');
}

const undispatched = (ids: string[]) =>
  owner.outboxEvent.count({ where: { id: { in: ids }, dispatchedAt: null } });

describe('exactly once under parallel relays', () => {
  it('two relays publish every event once and mark each dispatched once', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 60; i++) {
      ids.push(
        await emit(owner, i % 2 ? tenantA.tenantId : tenantB.tenantId, 'tenant.created', { n: i }),
      );
    }
    const published = new Map<string, number>();
    const publish = async (e: ClaimedOutboxEvent) => {
      // Slow enough that the two relays overlap on the same table.
      await new Promise((r) => setTimeout(r, 5));
      published.set(e.id, (published.get(e.id) ?? 0) + 1);
    };
    await Promise.all([drain(publish), drain(publish)]);

    expect(ids.every((id) => published.get(id) === 1)).toBe(true);
    expect(await undispatched(ids)).toBe(0);
    const rows = await owner.outboxEvent.findMany({ where: { id: { in: ids } } });
    expect(
      rows.every((r) => r.attempts === 1 && r.lastError === null && r.deadLetteredAt === null),
    ).toBe(true);
    // None of this test's events is claimed again.
    const again: string[] = [];
    await relayOnce(env, async (e) => void again.push(e.id));
    expect(again.filter((id) => ids.includes(id))).toEqual([]);
  });

  it('with real BullMQ: one job per event (job id = event id), job_runs QUEUED, payload ids only', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 30; i++)
      ids.push(await emit(owner, tenantA.tenantId, 'invitation.created', { n: i }));
    const publish = bullPublisher(env, queues);
    await Promise.all([drain(publish), drain(publish), drain(publish)]);

    const jobs = await queues.events.getJobs(['waiting', 'delayed', 'active', 'completed']);
    const mine = jobs.filter((j) => ids.includes(j.id ?? ''));
    expect(mine.length).toBe(30);
    expect(new Set(mine.map((j) => j.id)).size).toBe(30);
    for (const job of mine) {
      expect(Object.keys(job.data).sort()).toEqual(
        ['eventType', 'outboxEventId', 'requestId', 'tenantId', 'triggeredBy'].sort(),
      );
      expect(job.data.tenantId).toBe(tenantA.tenantId);
      expect(job.data.outboxEventId).toBe(job.id);
    }
    const runs = await owner.jobRun.findMany({
      where: { tenantId: tenantA.tenantId, jobId: { in: ids } },
    });
    expect(runs.length).toBe(30);
    expect(runs.every((r) => r.status === 'QUEUED' && r.queue === 'outbox-events')).toBe(true);
    expect(await undispatched(ids)).toBe(0);
  });

  it('a repeated add of the same event (crash after publish, before commit) does not create a second job', async () => {
    const id = await emit(owner, tenantA.tenantId, 'tenant.created', {});
    const publish = bullPublisher(env, queues);
    const event: ClaimedOutboxEvent = {
      id,
      tenantId: tenantA.tenantId,
      eventType: 'tenant.created',
      attempts: 0,
      occurredAt: new Date(),
    };
    await publish(event);
    await publish(event);
    const jobs = await queues.events.getJobs(['waiting', 'delayed', 'active', 'completed']);
    expect(jobs.filter((j) => j.id === id)).toHaveLength(1);
  });
});

describe('retry with exponential backoff, then dead letter', () => {
  it('records a code (never the error text), backs off 1 s, 2 s, then dead-letters at the limit', async () => {
    const id = await emit(owner, tenantA.tenantId, 'tenant.created', {});
    const failing = async () => {
      throw new Error(`redis said no for ${tenantA.adminEmail}`); // text must not be stored
    };
    const t0 = new Date();
    const retryDelay = async () => {
      const row = await owner.outboxEvent.findUniqueOrThrow({ where: { id } });
      return row.nextAttemptAt!.getTime() - t0.getTime();
    };
    const makeEligible = () =>
      owner.outboxEvent.update({
        where: { id },
        data: { nextAttemptAt: new Date(Date.now() - 1000) },
      });

    // Attempt 1 fails: retry after base * 2^0 = 1 s.
    let r = await relayOnce(env, failing, () => t0);
    expect(r).toMatchObject({ claimed: expect.any(Number), retried: expect.any(Number) });
    let row = await owner.outboxEvent.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({
      attempts: 1,
      lastError: 'publish_failed',
      dispatchedAt: null,
      deadLetteredAt: null,
    });
    expect(await retryDelay()).toBe(1000);

    // Not eligible yet: the relay does not touch it.
    const claimedEarly: string[] = [];
    await relayOnce(
      env,
      async (e) => {
        claimedEarly.push(e.id);
      },
      () => t0,
    );
    expect(claimedEarly).not.toContain(id);
    expect((await owner.outboxEvent.findUniqueOrThrow({ where: { id } })).attempts).toBe(1);

    // Attempt 2 fails: 2 s.
    await makeEligible();
    await relayOnce(env, failing, () => t0);
    row = await owner.outboxEvent.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ attempts: 2, lastError: 'publish_failed', deadLetteredAt: null });
    expect(await retryDelay()).toBe(2000);

    // Attempt 3 (= RELAY_MAX_ATTEMPTS) fails: dead-lettered, no further retry.
    await makeEligible();
    r = await relayOnce(env, failing, () => t0);
    expect(r.deadLettered).toBeGreaterThanOrEqual(1);
    row = await owner.outboxEvent.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({
      attempts: 3,
      lastError: 'publish_failed',
      dispatchedAt: null,
      nextAttemptAt: null,
    });
    expect(row.deadLetteredAt).not.toBeNull();
    await makeEligible().catch(() => undefined);
    const claimedAfter: string[] = [];
    await relayOnce(env, async (e) => void claimedAfter.push(e.id));
    expect(claimedAfter).not.toContain(id);
    expect(JSON.stringify(row)).not.toContain('@');
  });

  it('succeeds on a later attempt: dispatched, error cleared, attempts counted', async () => {
    const id = await emit(owner, tenantA.tenantId, 'tenant.created', {});
    let calls = 0;
    const flaky = async () => {
      calls += 1;
      if (calls === 1) throw new Error('first try fails');
    };
    await relayOnce(env, flaky);
    await owner.outboxEvent.update({
      where: { id },
      data: { nextAttemptAt: new Date(Date.now() - 1000) },
    });
    await relayOnce(env, flaky);
    const row = await owner.outboxEvent.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({
      attempts: 2,
      lastError: null,
      nextAttemptAt: null,
      deadLetteredAt: null,
    });
    expect(row.dispatchedAt).not.toBeNull();
  });

  it('a queue outage is retried as queue_unavailable and the event is not lost', async () => {
    const id = await emit(owner, tenantB.tenantId, 'tenant.created', {});
    const broken = testQueues(testEnv());
    await broken.events.close(); // adding to a closed queue throws
    await relayOnce(env, bullPublisher(env, broken));
    const row = await owner.outboxEvent.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ attempts: 1, lastError: 'queue_unavailable', dispatchedAt: null });
    await broken.delivery.close();
    await broken.reminders.close();
    // The relay recovers once the queue is back.
    await owner.outboxEvent.update({
      where: { id },
      data: { nextAttemptAt: new Date(Date.now() - 1000) },
    });
    await relayOnce(env, bullPublisher(env, queues));
    expect(
      (await owner.outboxEvent.findUniqueOrThrow({ where: { id } })).dispatchedAt,
    ).not.toBeNull();
  });
});

describe('claim rules', () => {
  it('ignores dispatched and dead-lettered events and respects the retry time', async () => {
    const done = await emit(owner, tenantA.tenantId, 'tenant.created', {});
    const dead = await emit(owner, tenantA.tenantId, 'tenant.created', {});
    const later = await emit(owner, tenantA.tenantId, 'tenant.created', {});
    const ready = await emit(owner, tenantA.tenantId, 'tenant.created', {});
    await owner.outboxEvent.update({ where: { id: done }, data: { dispatchedAt: new Date() } });
    await owner.outboxEvent.update({ where: { id: dead }, data: { deadLetteredAt: new Date() } });
    await owner.outboxEvent.update({
      where: { id: later },
      data: { nextAttemptAt: new Date(Date.now() + 3_600_000) },
    });
    const seen: string[] = [];
    await drain(async (e) => void seen.push(e.id));
    expect(seen).toContain(ready);
    expect(seen).not.toContain(done);
    expect(seen).not.toContain(dead);
    expect(seen).not.toContain(later);
  });
});
