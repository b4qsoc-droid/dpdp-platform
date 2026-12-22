/**
 * M15/M16 deadlines: the hourly job's 7-day and 1-day grievance reminders (once each), escalation of
 * overdue grievances and rights requests (once), and the content-free email to a Data Principal.
 * Real Postgres and Redis, a recording mailer, synthetic @example.test data only.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { EnvelopeCipher, LocalKeyProvider } from '@dpdp/crypto';
import type { OwnerClient } from '@dpdp/database/test-support';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runCaseDeadlineScan } from '../src/case-deadlines.js';
import { deliverNotification } from '../src/delivery.js';
import type { WorkerEnv } from '../src/env.js';
import { processEvent } from '../src/events.js';
import type { Queues } from '../src/queues.js';
import {
  FakeMailer,
  addAdmin,
  emit,
  newTenant,
  ownerClient,
  testEnv,
  testQueues,
} from './support/helpers.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const hex = (n = 3) => randomBytes(n).toString('hex');

let owner: OwnerClient;
let env: WorkerEnv;
let queues: Queues;
let startedAt: Date;

beforeAll(() => {
  startedAt = new Date();
  owner = ownerClient();
  env = testEnv();
  queues = testQueues(env);
});

afterAll(async () => {
  // The relay tests claim every undispatched event in the shared test database: leave none behind.
  await owner.outboxEvent.updateMany({
    where: { occurredAt: { gte: startedAt }, dispatchedAt: null },
    data: { dispatchedAt: new Date() },
  });
  await queues.close();
  await owner.$disconnect();
});

async function grievance(
  tenantId: string,
  dueAt: Date,
  over: { assigneeUserId?: string | null; status?: 'ASSIGNED' | 'RESOLVED' | 'CLOSED' } = {},
) {
  return owner.grievance.create({
    data: {
      tenantId,
      reference: `GR-2027-${Math.floor(Math.random() * 1e6)
        .toString()
        .padStart(6, '0')}`,
      status: over.status ?? 'ASSIGNED',
      channel: 'PRIVACY_CENTRE',
      category: 'OTHER',
      assigneeUserId: over.assigneeUserId ?? null,
      receivedAt: new Date(dueAt.getTime() - 30 * DAY),
      dueAt,
    },
  });
}

async function rightsRequest(
  tenantId: string,
  dueAt: Date | null,
  status: 'IN_PROGRESS' | 'RESPONDED' = 'IN_PROGRESS',
) {
  return owner.privacyRequest.create({
    data: {
      tenantId,
      reference: `PR-2027-${Math.floor(Math.random() * 1e6)
        .toString()
        .padStart(6, '0')}`,
      type: 'ACCESS',
      status,
      channel: 'PRIVACY_CENTRE',
      dueAt,
    },
  });
}

const notificationsOf = (tenantId: string, relatedId: string) =>
  owner.notification.findMany({ where: { tenantId, relatedId }, orderBy: { createdAt: 'asc' } });

describe('grievance reminders', () => {
  it('sends the 7-day reminder once, then the 1-day reminder once, to the assignee only', async () => {
    const t = await newTenant(owner);
    const assignee = await addAdmin(owner, t.tenantId);
    const now = new Date();
    const g = await grievance(t.tenantId, new Date(now.getTime() + 6.5 * DAY), {
      assigneeUserId: assignee.id,
    });

    const first = await runCaseDeadlineScan(env, queues, now);
    expect(first.reminders).toBeGreaterThanOrEqual(2);
    let rows = await notificationsOf(t.tenantId, g.id);
    expect(rows).toHaveLength(2); // IN_APP + EMAIL
    expect(rows.every((n) => n.templateKey === 'grievance_due_7d')).toBe(true);
    expect(rows.every((n) => n.recipientUserId === assignee.id)).toBe(true);
    expect(rows.map((n) => n.dedupeKey)).toEqual(
      expect.arrayContaining([expect.stringContaining(`case:grievance:${g.id}:7d`)]),
    );

    // Same threshold again (a retry, a restart, the next hour): nothing new.
    await runCaseDeadlineScan(env, queues, new Date(now.getTime() + HOUR));
    await runCaseDeadlineScan(env, queues, new Date(now.getTime() + 2 * HOUR));
    expect(await notificationsOf(t.tenantId, g.id)).toHaveLength(2);

    // 20 hours before the deadline: the 1-day reminder, once.
    const late = new Date(g.dueAt.getTime() - 20 * HOUR);
    await runCaseDeadlineScan(env, queues, late);
    await runCaseDeadlineScan(env, queues, new Date(late.getTime() + HOUR));
    rows = await notificationsOf(t.tenantId, g.id);
    expect(rows).toHaveLength(4);
    expect(rows.filter((n) => n.templateKey === 'grievance_due_1d')).toHaveLength(2);
    expect(rows.filter((n) => n.templateKey === 'grievance_due_7d')).toHaveLength(2);
    // Nothing about the grievance is escalated before its due date.
    expect((await owner.grievance.findUniqueOrThrow({ where: { id: g.id } })).isEscalated).toBe(
      false,
    );
  });

  it('does not send a false "7 days" reminder to an item first seen inside the last day', async () => {
    const t = await newTenant(owner);
    const g = await grievance(t.tenantId, new Date(Date.now() + 10 * HOUR));
    await runCaseDeadlineScan(env, queues);
    const rows = await notificationsOf(t.tenantId, g.id);
    expect(rows.map((n) => n.templateKey)).toEqual(['grievance_due_1d', 'grievance_due_1d']);
    // Unassigned: the client admin is told.
    expect(rows.every((n) => n.recipientUserId === t.adminId)).toBe(true);
  });

  it('ignores resolved, closed and far-off grievances', async () => {
    const t = await newTenant(owner);
    const soon = new Date(Date.now() + 2 * DAY);
    const resolved = await grievance(t.tenantId, soon, { status: 'RESOLVED' });
    const closed = await grievance(t.tenantId, soon, { status: 'CLOSED' });
    const far = await grievance(t.tenantId, new Date(Date.now() + 20 * DAY));
    await runCaseDeadlineScan(env, queues);
    for (const g of [resolved, closed, far]) {
      expect(await notificationsOf(t.tenantId, g.id)).toHaveLength(0);
    }
  });
});

describe('escalation of overdue items', () => {
  it('escalates an overdue grievance once, with an event, audit row, outbox event and one notice', async () => {
    const t = await newTenant(owner);
    const assignee = await addAdmin(owner, t.tenantId);
    const now = new Date();
    const g = await grievance(t.tenantId, new Date(now.getTime() - HOUR), {
      assigneeUserId: assignee.id,
    });

    const first = await runCaseDeadlineScan(env, queues, now);
    expect(first.escalated).toBeGreaterThanOrEqual(1);
    const row = await owner.grievance.findUniqueOrThrow({ where: { id: g.id } });
    expect(row).toMatchObject({ isEscalated: true, status: 'ASSIGNED' });
    expect(row.escalatedAt).not.toBeNull();
    const events = await owner.grievanceEvent.findMany({ where: { grievanceId: g.id } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      eventType: 'ESCALATED',
      actorType: 'SYSTEM',
      fromStatus: 'ASSIGNED',
      toStatus: 'ASSIGNED',
      note: null,
    });
    const outbox = await owner.outboxEvent.findMany({
      where: { tenantId: t.tenantId, aggregateId: g.id, eventType: 'grievance.status_changed' },
    });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.payload).toMatchObject({
      actor: { type: 'SYSTEM', id: null },
      data: { case_id: g.id, from_status: 'ASSIGNED', to_status: 'ASSIGNED' },
    });
    expect(
      await owner.auditEvent.count({
        where: { tenantId: t.tenantId, action: 'grievance.escalated_overdue', targetId: g.id },
      }),
    ).toBe(1);
    let rows = await notificationsOf(t.tenantId, g.id);
    expect(rows).toHaveLength(2);
    expect(rows.every((n) => n.templateKey === 'grievance_overdue')).toBe(true);

    // Run it again, and again later: it is never escalated or announced twice.
    await runCaseDeadlineScan(env, queues, now);
    await runCaseDeadlineScan(env, queues, new Date(now.getTime() + 3 * DAY));
    expect(await owner.grievanceEvent.count({ where: { grievanceId: g.id } })).toBe(1);
    expect(
      await owner.outboxEvent.count({
        where: { aggregateId: g.id, eventType: 'grievance.status_changed' },
      }),
    ).toBe(1);
    rows = await notificationsOf(t.tenantId, g.id);
    expect(rows).toHaveLength(2);
  });

  it('flags overdue rights requests that have a due date, and leaves the rest alone', async () => {
    const t = await newTenant(owner);
    const now = new Date();
    const overdue = await rightsRequest(t.tenantId, new Date(now.getTime() - HOUR));
    const noSla = await rightsRequest(t.tenantId, null); // SLA not configured: never touched
    const answered = await rightsRequest(t.tenantId, new Date(now.getTime() - DAY), 'RESPONDED');
    const upcoming = await rightsRequest(t.tenantId, new Date(now.getTime() + 2 * DAY));

    await runCaseDeadlineScan(env, queues, now);
    await runCaseDeadlineScan(env, queues, now);

    const flag = async (id: string) =>
      (await owner.privacyRequest.findUniqueOrThrow({ where: { id } })).isEscalated;
    expect(await flag(overdue.id)).toBe(true);
    expect(await flag(noSla.id)).toBe(false);
    expect(await flag(answered.id)).toBe(false);
    expect(await flag(upcoming.id)).toBe(false);
    const events = await owner.privacyRequestEvent.findMany({ where: { requestId: overdue.id } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ eventType: 'ESCALATED', actorType: 'SYSTEM' });
    expect(
      await owner.outboxEvent.count({
        where: { aggregateId: overdue.id, eventType: 'privacy_request.status_changed' },
      }),
    ).toBe(1);
    const rows = await notificationsOf(t.tenantId, overdue.id);
    expect(rows.map((n) => n.templateKey)).toEqual(['request_overdue', 'request_overdue']);
    // Rights requests get no countdown reminders (that is a grievance feature).
    expect(await notificationsOf(t.tenantId, upcoming.id)).toHaveLength(0);
  });

  it('keeps tenants apart: an overdue item of one tenant never notifies another', async () => {
    const a = await newTenant(owner);
    const b = await newTenant(owner);
    const g = await grievance(a.tenantId, new Date(Date.now() - HOUR));
    await runCaseDeadlineScan(env, queues);
    expect(await owner.notification.count({ where: { tenantId: b.tenantId } })).toBe(0);
    expect(
      (await notificationsOf(a.tenantId, g.id)).every((n) => n.recipientUserId === a.adminId),
    ).toBe(true);
  });
});

describe('email to a Data Principal', () => {
  const cipher = () => new EnvelopeCipher(LocalKeyProvider.fromEnv());

  async function queued(tenantId: string, address: string, link = '/p/acme-1a2b3c') {
    const id = randomUUID();
    const n = await owner.notification.create({
      data: {
        tenantId,
        channel: 'EMAIL',
        templateKey: 'portal_update',
        subjectLine: 'You have an update from the privacy centre',
        payload: { link },
        recipientAddressEnc: new Uint8Array(
          await cipher().encrypt(address, `${tenantId}:notifications.recipient_address_enc`),
        ),
        status: 'QUEUED',
        relatedType: 'privacy_request',
        relatedId: id,
        dedupeKey: `portal-update:${id}`,
      },
    });
    return { n, caseId: id };
  }
  const job = (tenantId: string, notificationId: string) => ({
    id: notificationId,
    attemptsMade: 0,
    opts: { attempts: 3 },
    data: { tenantId, requestId: null, triggeredBy: null, notificationId },
  });

  it('decrypts the address at send time and says only that an update exists', async () => {
    const t = await newTenant(owner);
    const address = `dp-${hex()}@example.test`;
    const { n } = await queued(t.tenantId, address);
    const mailer = new FakeMailer();
    const pub = testEnv({ PUBLIC_BASE_URL: 'https://privacy.example.test' });

    expect(await deliverNotification(job(t.tenantId, n.id), pub, mailer)).toBe('sent');
    expect(mailer.sent).toHaveLength(1);
    const mail = mailer.sent[0]!;
    expect(mail.to).toBe(address);
    expect(mail.subject).toBe('You have an update from the privacy centre');
    expect(mail.text).toContain('https://privacy.example.test/p/acme-1a2b3c');
    // Fixed text: no name, no case reference, no content, no address.
    expect(mail.text).not.toContain(address);
    expect(mail.text).not.toMatch(/PR-\d|GR-\d|Dear|Hello/);
    const row = await owner.notification.findUniqueOrThrow({ where: { id: n.id } });
    expect(row.status).toBe('SENT');
    expect(JSON.stringify(row)).not.toContain(address);
    // A second delivery of the same notification sends nothing.
    expect(await deliverNotification(job(t.tenantId, n.id), pub, mailer)).toBe('skipped');
    expect(mailer.sent).toHaveLength(1);
  });

  it('falls back to the app origin, and cancels an unsafe link or an undecryptable address', async () => {
    const t = await newTenant(owner);
    const mailer = new FakeMailer();
    const ok = await queued(t.tenantId, `dp-${hex()}@example.test`);
    await deliverNotification(job(t.tenantId, ok.n.id), env, mailer);
    expect(mailer.sent[0]!.text).toContain('http://localhost:3000/p/acme-1a2b3c');

    const unsafe = await queued(
      t.tenantId,
      `dp-${hex()}@example.test`,
      'https://evil.example.test/x',
    );
    expect(await deliverNotification(job(t.tenantId, unsafe.n.id), env, mailer)).toBe('skipped');
    expect(
      (await owner.notification.findUniqueOrThrow({ where: { id: unsafe.n.id } })).status,
    ).toBe('CANCELLED');

    // Sealed for another tenant: the context does not match, so it is never sent.
    const other = await newTenant(owner);
    const wrong = await queued(other.tenantId, `dp-${hex()}@example.test`);
    await owner.notification.update({
      where: { id: wrong.n.id },
      data: {
        recipientAddressEnc: new Uint8Array(
          await cipher().encrypt(
            'x@example.test',
            `${t.tenantId}:notifications.recipient_address_enc`,
          ),
        ),
      },
    });
    const before = mailer.sent.length;
    await expect(
      deliverNotification(job(other.tenantId, wrong.n.id), env, mailer),
    ).rejects.toBeDefined();
    expect(mailer.sent.length).toBe(before);
  });

  it('the event consumer queues the Data Principal email for the case in the event, once', async () => {
    const t = await newTenant(owner);
    const { n, caseId } = await queued(t.tenantId, `dp-${hex()}@example.test`);
    const eventId = await emit(
      owner,
      t.tenantId,
      'privacy_request.status_changed',
      { case_id: caseId, from_status: 'ACTION_APPROVED', to_status: 'RESPONDED' },
      { type: 'USER', id: t.adminId },
      caseId,
    );
    const consume = (attemptsMade: number) =>
      processEvent(
        {
          id: eventId,
          attemptsMade,
          opts: { attempts: 3 },
          data: {
            tenantId: t.tenantId,
            requestId: null,
            triggeredBy: null,
            outboxEventId: eventId,
            eventType: 'privacy_request.status_changed',
          },
        },
        env,
        queues,
      );
    const first = await consume(0);
    expect(first.deliveriesQueued).toBe(1);
    expect(await queues.delivery.getJob(n.id)).toBeDefined();
    // Redelivery adds no second job (same job id) and no second notification.
    await consume(1);
    expect(await owner.notification.count({ where: { tenantId: t.tenantId } })).toBe(1);
  });
});
