/**
 * T02 release gate, background jobs: a job payload names its tenant, and that tenant is the only one its
 * work can touch. The report, scan, document-export and evidence-invalidation jobs are covered in their own
 * files (reports.test.ts, files.test.ts, documents.test.ts, evidence-invalidated.test.ts); this file covers
 * the two consumers that had no cross-tenant case: email delivery and the outbox-event consumer.
 *
 * A job for tenant B that carries an id belonging to tenant A finds nothing, sends nothing, writes nothing
 * in A, and does not retry forever. Real Postgres (row-level security) and BullMQ-shaped job arguments.
 */
import type { OwnerClient } from '@dpdp/database/test-support';
import { UnrecoverableError } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deliverNotification } from '../src/delivery.js';
import { processEvent } from '../src/events.js';
import {
  FakeMailer,
  clearPendingOutbox,
  emit,
  fakeJob,
  newTenant,
  ownerClient,
  testEnv,
  testQueues,
  type TestTenant,
} from './support/helpers.js';

let owner: OwnerClient;
let a: TestTenant;
let b: TestTenant;

beforeAll(async () => {
  owner = ownerClient();
  a = await newTenant(owner);
  b = await newTenant(owner);
});

afterAll(async () => {
  await clearPendingOutbox(owner);
  await owner.$disconnect();
});

describe('T02: a job for tenant B cannot touch tenant A', () => {
  it("email delivery: B's job naming A's notification sends nothing and leaves A's row as it was", async () => {
    const n = await owner.notification.create({
      data: {
        tenantId: a.tenantId,
        channel: 'EMAIL',
        recipientUserId: a.adminId,
        templateKey: 'trial_ending',
        subjectLine: 'Your trial ends soon',
        payload: { link: '/settings/subscription' },
        status: 'QUEUED',
        dedupeKey: `gate:${a.tenantId}:${Date.now()}`,
      },
    });
    const mailer = new FakeMailer();
    const outcome = await deliverNotification(
      fakeJob({ tenantId: b.tenantId, notificationId: n.id }, `gate-${n.id}`),
      testEnv(),
      mailer,
    );
    expect(outcome).toBe('skipped');
    expect(mailer.attempts).toBe(0);
    expect(mailer.sent).toEqual([]);
    const after = await owner.notification.findUniqueOrThrow({ where: { id: n.id } });
    expect(after).toMatchObject({ status: 'QUEUED', attempts: 0, sentAt: null, lastError: null });

    // The same job with A's own tenant does send it: the id was real.
    const own = await deliverNotification(
      fakeJob({ tenantId: a.tenantId, notificationId: n.id }, `gate-own-${n.id}`),
      testEnv(),
      mailer,
    );
    expect(own).toBe('sent');
    expect(mailer.sent.map((m) => m.to)).toEqual([a.adminEmail]);
  });

  it("outbox consumer: B's job naming A's event fails permanently and creates no notification anywhere", async () => {
    const eventId = await emit(
      owner,
      a.tenantId,
      'tenant.created',
      {},
      {
        type: 'USER',
        id: a.adminId,
      },
    );
    const env = testEnv();
    const queues = testQueues(env);
    try {
      const notifications = () =>
        owner.notification.count({ where: { tenantId: { in: [a.tenantId, b.tenantId] } } });
      const before = await notifications();
      const run = processEvent(
        fakeJob(
          { tenantId: b.tenantId, outboxEventId: eventId, eventType: 'tenant.created' },
          eventId,
        ),
        env,
        queues,
      );
      await expect(run).rejects.toMatchObject({ code: 'event_not_found' });
      await expect(run).rejects.toBeInstanceOf(UnrecoverableError); // no retries
      expect(await notifications()).toBe(before);
      expect(await queues.delivery.count()).toBe(0);

      // A's own job for the same event does its work.
      const own = await processEvent(
        fakeJob(
          { tenantId: a.tenantId, outboxEventId: eventId, eventType: 'tenant.created' },
          `${eventId}-own`,
        ),
        env,
        queues,
      );
      expect(own.created).toBeGreaterThan(0);
      expect(await owner.notification.count({ where: { tenantId: b.tenantId } })).toBe(0);
    } finally {
      await queues.close();
    }
  });
});
