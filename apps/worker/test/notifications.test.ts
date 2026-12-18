/**
 * M33: outbox event -> notification rows -> email delivery, end to end through the relay, BullMQ and
 * the consumer, with real Postgres and Redis and a recording mailer. Synthetic @example.test only.
 */
import { randomUUID } from 'node:crypto';
import type { OwnerClient } from '@dpdp/database/test-support';
import type { Worker } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { redisConnection } from '../src/connection.js';
import type { WorkerEnv } from '../src/env.js';
import { processEvent } from '../src/events.js';
import { bullPublisher, relayOnce } from '../src/relay.js';
import { deliveryJobOptions, type Queues } from '../src/queues.js';
import { startWorkers } from '../src/workers.js';
import {
  clearPendingOutbox,
  FakeMailer,
  addAdmin,
  captureLogs,
  dumpQueues,
  emit,
  newStaff,
  newTenant,
  ownerClient,
  smtpConnectionError,
  testEnv,
  testQueues,
  waitFor,
} from './support/helpers.js';

const EMAIL = /[^\s"'<>]+@[^\s"'<>]+\.[^\s"'<>]+/;

let owner: OwnerClient;
let logs: ReturnType<typeof captureLogs>;

interface Rig {
  env: WorkerEnv;
  queues: Queues;
  mailer: FakeMailer;
  workers: Worker[];
  /** Relay passes until nothing is left to claim. */
  pump(): Promise<void>;
  close(): Promise<void>;
}

function rig(overrides: Record<string, string> = {}): Rig {
  const env = testEnv(overrides);
  const queues = testQueues(env);
  const mailer = new FakeMailer();
  const workers = startWorkers(env, redisConnection(env.REDIS_URL), queues, mailer);
  const publish = bullPublisher(env, queues);
  return {
    env,
    queues,
    mailer,
    workers,
    pump: async () => {
      for (let i = 0; i < 50; i++) if ((await relayOnce(env, publish)).claimed === 0) return;
    },
    close: async () => {
      await Promise.all(workers.map((w) => w.close()));
      await queues.close();
    },
  };
}

beforeAll(() => {
  owner = ownerClient();
  logs = captureLogs();
});

afterAll(async () => {
  logs.stop();
  await clearPendingOutbox(owner);
  await owner.$disconnect();
});

const notificationsOf = (tenantId: string, userId: string) =>
  owner.notification.findMany({
    where: { tenantId, recipientUserId: userId },
    orderBy: { id: 'asc' },
  });

async function tenantName(tenantId: string): Promise<{ name: string; slug: string }> {
  return owner.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { name: true, slug: true },
  });
}

describe('event -> notifications -> email', () => {
  let r: Rig;
  beforeAll(() => {
    r = rig();
  });
  afterAll(() => r.close());

  it('tenant.created: the creator gets an in-app notification and a safe email', async () => {
    const t = await newTenant(owner);
    await emit(
      owner,
      t.tenantId,
      'tenant.created',
      { tenant_id: t.tenantId },
      { type: 'USER', id: t.adminId },
    );
    await r.pump();
    const rows = await waitFor(async () => {
      const found = await notificationsOf(t.tenantId, t.adminId);
      return found.length === 2 && found.every((n) => n.status === 'SENT') ? found : null;
    }, 'both notifications sent');

    const inApp = rows.find((n) => n.channel === 'IN_APP')!;
    const email = rows.find((n) => n.channel === 'EMAIL')!;
    expect(inApp).toMatchObject({
      templateKey: 'workspace_ready',
      status: 'SENT',
      recipientUserId: t.adminId,
    });
    expect(inApp.sentAt).not.toBeNull();
    // Delivery history on the email row: status, attempts, error code, sent_at.
    expect(email).toMatchObject({ status: 'SENT', attempts: 1, lastError: null });
    expect(email.sentAt).not.toBeNull();
    expect(email.payload).toEqual({ link: '/workspace' });

    const mail = r.mailer.sent.filter((m) => m.to === t.adminEmail);
    expect(mail).toHaveLength(1);
    const { name, slug } = await tenantName(t.tenantId);
    expect(mail[0]!.subject).toBe('Your workspace is ready');
    for (const text of [mail[0]!.subject, mail[0]!.text]) {
      expect(text).not.toContain(name);
      expect(text).not.toContain(slug);
      expect(text).not.toContain(t.adminEmail);
      expect(text).not.toMatch(EMAIL);
    }
    // Links only to our own host.
    const links = mail[0]!.text.match(/https?:\/\/[^\s]+/g) ?? [];
    expect(links).toEqual(['http://localhost:3000/workspace']);

    // The jobs are recorded. The delivery marks the notification SENT before it writes its job run
    // as SUCCEEDED (and the event job records SUCCEEDED just after queueing the email), so wait for
    // both runs instead of reading them the moment the notification is SENT.
    const runs = await waitFor(async () => {
      const found = await owner.jobRun.findMany({ where: { tenantId: t.tenantId } });
      return found.length === 2 && found.every((j) => j.status === 'SUCCEEDED') ? found : null;
    }, 'both job runs SUCCEEDED');
    expect(runs.map((j) => [j.queue, j.status]).sort()).toEqual([
      ['notification-delivery', 'SUCCEEDED'],
      ['outbox-events', 'SUCCEEDED'],
    ]);
    expect(runs.every((j) => j.error === null && j.attempts >= 1)).toBe(true);
  });

  it('invitation.created: the OTHER client admins get an in-app notice; nobody is emailed', async () => {
    const t = await newTenant(owner);
    const second = await addAdmin(owner, t.tenantId);
    const before = r.mailer.sent.length;
    await emit(
      owner,
      t.tenantId,
      'invitation.created',
      { invitation_id: randomUUID(), role: 'AUDITOR' },
      { type: 'USER', id: t.adminId },
    );
    await r.pump();
    const rows = await waitFor(async () => {
      const found = await notificationsOf(t.tenantId, second.id);
      return found.length ? found : null;
    }, 'notification for the second admin');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      channel: 'IN_APP',
      templateKey: 'invitation_issued',
      status: 'SENT',
    });
    expect(await notificationsOf(t.tenantId, t.adminId)).toHaveLength(0); // the inviter
    expect(r.mailer.sent.length).toBe(before);
  });

  it('support_access.requested goes to every client admin; approved goes to the staff member by email only', async () => {
    const t = await newTenant(owner);
    const second = await addAdmin(owner, t.tenantId);
    const staff = await newStaff(owner);
    const grant = await owner.supportAccessGrant.create({
      data: {
        tenantId: t.tenantId,
        staffUserId: staff.id,
        reason: 'synthetic reason text',
        requestedDurationMinutes: 30,
      },
    });
    await emit(
      owner,
      t.tenantId,
      'support_access.requested',
      { grant_id: grant.id, requested_duration_minutes: 30 },
      { type: 'PLATFORM_STAFF', id: staff.id },
      grant.id,
    );
    await r.pump();
    for (const admin of [t.adminId, second.id]) {
      const rows = await waitFor(async () => {
        const found = await notificationsOf(t.tenantId, admin);
        return found.length === 2 && found.every((n) => n.status === 'SENT') ? found : null;
      }, 'admin notified');
      expect(rows.map((n) => n.channel).sort()).toEqual(['EMAIL', 'IN_APP']);
    }
    const subjects = r.mailer.sent
      .filter((m) => [t.adminEmail, second.email].includes(m.to))
      .map((m) => m.subject);
    expect(subjects).toEqual([
      'A support access request needs your decision',
      'A support access request needs your decision',
    ]);
    // The staff member's reason text never leaves the grant row.
    expect(JSON.stringify(r.mailer.sent)).not.toContain('synthetic reason text');

    await emit(
      owner,
      t.tenantId,
      'support_access.approved',
      { grant_id: grant.id, allow_write: false, expires_at: new Date().toISOString() },
      { type: 'USER', id: t.adminId },
      grant.id,
    );
    await r.pump();
    const staffRows = await waitFor(async () => {
      const found = await notificationsOf(t.tenantId, staff.id);
      return found.length && found.every((n) => n.status === 'SENT') ? found : null;
    }, 'staff notified');
    expect(staffRows).toHaveLength(1);
    expect(staffRows[0]).toMatchObject({
      channel: 'EMAIL',
      templateKey: 'support_access_approved',
    });
    expect(r.mailer.sent.filter((m) => m.to === staff.email).map((m) => m.subject)).toEqual([
      'Your support access request was approved',
    ]);
  });

  it('tenant.suspended / tenant.reactivated notify every client admin with the category only, never free text', async () => {
    const t = await newTenant(owner);
    const second = await addAdmin(owner, t.tenantId);
    const leak = 'unpaid invoice 4711 for the Example Corp account';
    await emit(
      owner,
      t.tenantId,
      'tenant.suspended',
      {
        tenant_id: t.tenantId,
        previous_status: 'ACTIVE',
        reason_category: 'BILLING',
        // Never produced by the API, but even if a producer did, the consumer must not read it.
        reason: leak,
      },
      { type: 'PLATFORM_STAFF', id: randomUUID() },
    );
    await emit(
      owner,
      t.tenantId,
      'tenant.reactivated',
      { tenant_id: t.tenantId, restored_status: 'ACTIVE' },
      { type: 'PLATFORM_STAFF', id: randomUUID() },
    );
    await r.pump();
    const admins = [t.adminId, second.id];
    const rows = await waitFor(async () => {
      const found = (await Promise.all(admins.map((id) => notificationsOf(t.tenantId, id)))).flat();
      return found.length === 8 && found.every((n) => n.status === 'SENT') ? found : null;
    }, 'four notifications per admin, all sent');

    for (const id of admins) {
      const mine = rows.filter((n) => n.recipientUserId === id);
      expect(mine.map((n) => [n.templateKey, n.channel]).sort()).toEqual([
        ['workspace_reactivated', 'EMAIL'],
        ['workspace_reactivated', 'IN_APP'],
        ['workspace_suspended_billing', 'EMAIL'],
        ['workspace_suspended_billing', 'IN_APP'],
      ]);
      expect(mine.every((n) => n.subjectLine !== null)).toBe(true);
    }
    const { name, slug } = await tenantName(t.tenantId);
    const mail = r.mailer.sent.filter((m) => [t.adminEmail, second.email].includes(m.to));
    expect(mail).toHaveLength(4);
    const suspended = mail.filter((m) => m.subject === 'Your workspace was suspended');
    expect(suspended).toHaveLength(2);
    for (const m of mail) {
      for (const text of [m.subject, m.text]) {
        expect(text).not.toContain(leak);
        expect(text).not.toContain('4711');
        expect(text).not.toContain(name);
        expect(text).not.toContain(slug);
        expect(text).not.toMatch(EMAIL);
      }
      expect(m.text.match(/https?:\/\/[^\s]+/g)).toEqual(['http://localhost:3000/workspace']);
    }
    expect(suspended[0]!.text).toContain('category: billing');
    expect(JSON.stringify(rows)).not.toContain(leak);
  });

  it('an unknown suspension category falls back to the generic one', async () => {
    const t = await newTenant(owner);
    await emit(owner, t.tenantId, 'tenant.suspended', {
      tenant_id: t.tenantId,
      previous_status: 'ACTIVE',
      reason_category: 'something-new <script>',
    });
    await r.pump();
    const rows = await waitFor(async () => {
      const found = await notificationsOf(t.tenantId, t.adminId);
      return found.length === 2 ? found : null;
    }, 'fallback notifications');
    expect(new Set(rows.map((n) => n.templateKey))).toEqual(new Set(['workspace_suspended_other']));
  });

  it('events that nobody is told about are consumed and recorded without notifications', async () => {
    const t = await newTenant(owner);
    const id = await emit(owner, t.tenantId, 'membership.revoked', {
      membership_id: randomUUID(),
      role: 'AUDITOR',
    });
    await r.pump();
    const run = await waitFor(
      () =>
        owner.jobRun.findFirst({ where: { tenantId: t.tenantId, jobId: id, status: 'SUCCEEDED' } }),
      'job run',
    );
    expect(run.queue).toBe('outbox-events');
    expect(await owner.notification.count({ where: { tenantId: t.tenantId } })).toBe(0);
  });

  it('a second delivery of the same event creates nothing and sends nothing', async () => {
    const t = await newTenant(owner);
    const id = await emit(owner, t.tenantId, 'tenant.created', {}, { type: 'USER', id: t.adminId });
    const job = {
      id,
      attemptsMade: 0,
      opts: { attempts: 3 },
      data: {
        tenantId: t.tenantId,
        requestId: null,
        triggeredBy: null,
        outboxEventId: id,
        eventType: 'tenant.created',
      },
    };
    const first = await processEvent(job, r.env, r.queues);
    expect(first.created).toBe(2);
    const second = await processEvent({ ...job, attemptsMade: 1 }, r.env, r.queues);
    expect(second.created).toBe(0);
    await waitFor(
      async () =>
        (await owner.notification.count({
          where: { tenantId: t.tenantId, status: 'SENT', channel: 'EMAIL' },
        })) === 1,
      'email sent',
    );
    await new Promise((res) => setTimeout(res, 300));
    expect(r.mailer.sent.filter((m) => m.to === t.adminEmail)).toHaveLength(1);
    expect(await owner.notification.count({ where: { tenantId: t.tenantId } })).toBe(2);
  });

  it('a recipient who left the workspace after the notification was created is not emailed', async () => {
    const t = await newTenant(owner);
    const leaver = await addAdmin(owner, t.tenantId);
    const row = await owner.notification.create({
      data: {
        tenantId: t.tenantId,
        channel: 'EMAIL',
        recipientUserId: leaver.id,
        templateKey: 'support_access_requested',
        subjectLine: 'A support access request needs your decision',
        payload: { link: '/settings/support-access' },
        status: 'QUEUED',
        dedupeKey: `test:${randomUUID()}`,
      },
    });
    await owner.membership.updateMany({
      where: { tenantId: t.tenantId, userId: leaver.id },
      data: { status: 'REVOKED', revokedAt: new Date() },
    });
    await r.queues.delivery.add(
      'send-email',
      { tenantId: t.tenantId, requestId: null, triggeredBy: null, notificationId: row.id },
      deliveryJobOptions(r.env, row.id),
    );
    const done = await waitFor(
      () => owner.notification.findFirst({ where: { id: row.id, status: 'CANCELLED' } }),
      'cancelled notification',
    );
    expect(done).toMatchObject({ lastError: 'recipient_unavailable', sentAt: null });
    expect(r.mailer.sent.some((m) => m.to === leaver.email)).toBe(false);
  });

  it('an event of a CLOSED tenant is dropped without retry', async () => {
    const t = await newTenant(owner, 'CLOSED');
    const id = await emit(owner, t.tenantId, 'tenant.created', {}, { type: 'USER', id: t.adminId });
    await r.pump();
    const job = await waitFor(async () => {
      const j = await r.queues.events.getJob(id);
      return j && (await j.isFailed()) ? j : null;
    }, 'failed job');
    expect(job.failedReason).toBe('tenant_closed');
    expect(job.attemptsMade).toBe(1); // unrecoverable: not retried
    expect(await owner.notification.count({ where: { tenantId: t.tenantId } })).toBe(0);
  });
});

describe('mailer failures are recorded and retried', () => {
  it('records the code on the row, retries with backoff, and succeeds; the address never leaves memory', async () => {
    const r = rig({ DELIVERY_BACKOFF_MS: '600' });
    try {
      const t = await newTenant(owner);
      r.mailer.failNext(2, () => smtpConnectionError(t.adminEmail));
      await emit(owner, t.tenantId, 'tenant.created', {}, { type: 'USER', id: t.adminId });
      await r.pump();

      // After the first failure: queued for retry, attempt and error code recorded.
      const failing = await waitFor(
        () =>
          owner.notification.findFirst({
            where: {
              tenantId: t.tenantId,
              channel: 'EMAIL',
              attempts: { gte: 1 },
              lastError: { not: null },
            },
          }),
        'first failure recorded',
      );
      expect(failing).toMatchObject({
        status: 'QUEUED',
        lastError: 'smtp_unreachable',
        sentAt: null,
      });

      const done = await waitFor(
        () =>
          owner.notification.findFirst({
            where: { tenantId: t.tenantId, channel: 'EMAIL', status: 'SENT' },
          }),
        'delivery after retries',
        30_000,
      );
      expect(done.attempts).toBe(3);
      expect(done.lastError).toBeNull();
      expect(done.sentAt).not.toBeNull();
      expect(r.mailer.attempts).toBe(3);
      expect(r.mailer.sent.filter((m) => m.to === t.adminEmail)).toHaveLength(1);

      const dump = await dumpQueues(r.queues);
      expect(dump).not.toContain(t.adminEmail);
      expect(dump).not.toContain('@example.test');
      expect(dump).not.toContain('ECONNREFUSED');
      // Same ordering as above: the row is SENT before the run is written as SUCCEEDED.
      const runs = await waitFor(async () => {
        const found = await owner.jobRun.findMany({
          where: { tenantId: t.tenantId, queue: 'notification-delivery' },
        });
        return found.length === 1 && found[0]!.status === 'SUCCEEDED' ? found : null;
      }, 'delivery run SUCCEEDED');
      expect(runs[0]).toMatchObject({ status: 'SUCCEEDED', attempts: 3 });
    } finally {
      await r.close();
    }
  });

  it('after the last attempt the notification is FAILED with a code and the job stays in the failed set', async () => {
    const r = rig();
    try {
      const t = await newTenant(owner);
      r.mailer.failForever(() =>
        Object.assign(new Error(`550 5.1.1 <${t.adminEmail}> user unknown`), { responseCode: 550 }),
      );
      await emit(owner, t.tenantId, 'tenant.created', {}, { type: 'USER', id: t.adminId });
      await r.pump();
      const row = await waitFor(
        () =>
          owner.notification.findFirst({
            where: { tenantId: t.tenantId, channel: 'EMAIL', status: 'FAILED' },
          }),
        'FAILED notification',
        30_000,
      );
      expect(row).toMatchObject({ attempts: 3, lastError: 'smtp_rejected', sentAt: null });
      expect(r.mailer.attempts).toBe(3);

      const job = await waitFor(async () => {
        const j = await r.queues.delivery.getJob(row.id);
        return j && (await j.isFailed()) ? j : null;
      }, 'failed job');
      expect(job.failedReason).toBe('smtp_rejected');
      expect(job.attemptsMade).toBe(3);
      const run = await owner.jobRun.findFirstOrThrow({
        where: { tenantId: t.tenantId, queue: 'notification-delivery' },
      });
      expect(run).toMatchObject({ status: 'FAILED', error: 'smtp_rejected', attempts: 3 });
      expect(JSON.stringify([row, run])).not.toMatch(EMAIL);
      const dump = await dumpQueues(r.queues);
      expect(dump).not.toContain(t.adminEmail);
      expect(dump).not.toContain('@example.test');
      expect(dump).not.toContain('user unknown');
    } finally {
      await r.close();
    }
  });
});

describe('no address anywhere but the user row', () => {
  it('outbox rows, notifications, job_runs, queue contents, logs and mail bodies contain no email address', async () => {
    const [outbox, notifications, runs] = await Promise.all([
      owner.outboxEvent.findMany(),
      owner.notification.findMany(),
      owner.jobRun.findMany(),
    ]);
    expect(notifications.length).toBeGreaterThan(5);
    for (const [name, rows] of [
      ['outbox_events', outbox],
      ['notifications', notifications],
      ['job_runs', runs],
    ] as const) {
      expect(JSON.stringify(rows), name).not.toMatch(EMAIL);
    }
    expect(
      notifications.every((n) => n.recipientAddressEnc === null && n.recipientAddressHash === null),
    ).toBe(true);
    expect(logs.lines.length).toBeGreaterThan(0);
    expect(logs.lines.join('\n')).not.toMatch(EMAIL);
  });
});
