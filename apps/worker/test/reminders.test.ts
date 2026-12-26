/**
 * Due-date reminders: trials ending within 3 days and support requests nearing their 24 h lapse,
 * one notification per recipient per item per day, however often the scan runs.
 */
import type { OwnerClient } from '@dpdp/database/test-support';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { WorkerEnv } from '../src/env.js';
import { REMINDER_WINDOWS, runReminderScan, scheduleReminders } from '../src/reminders.js';
import type { Queues } from '../src/queues.js';
import {
  clearPendingOutbox,
  addAdmin,
  newStaff,
  newTenant,
  ownerClient,
  testEnv,
  testQueues,
} from './support/helpers.js';
import { auditSafeSuffix } from '@dpdp/database/test-support';

const HOUR = 3_600_000;

let owner: OwnerClient;
let env: WorkerEnv;
let queues: Queues;

beforeAll(() => {
  owner = ownerClient();
  env = testEnv();
  queues = testQueues(env);
});

afterAll(async () => {
  await queues.close();
  await clearPendingOutbox(owner);
  await owner.$disconnect();
});

async function trialPlan() {
  return owner.plan.create({
    data: {
      code: `TRIAL-${auditSafeSuffix()}`,
      name: 'Trial (test)',
      isTrial: true,
      trialDays: 14,
      isActive: false,
    },
  });
}

async function trialFor(tenantId: string, endsInHours: number) {
  const plan = await trialPlan();
  return owner.subscription.create({
    data: {
      tenantId,
      planId: plan.id,
      status: 'TRIALING',
      startsAt: new Date(Date.now() - 5 * 24 * HOUR),
      trialEndsAt: new Date(Date.now() + endsInHours * HOUR),
    },
  });
}

const remindersOf = (tenantId: string) =>
  owner.notification.findMany({ where: { tenantId, dedupeKey: { startsWith: 'rem:' } } });

describe('trial ending', () => {
  it('notifies each client admin once per day, in app and by email, and again the next day', async () => {
    const t = await newTenant(owner);
    const second = await addAdmin(owner, t.tenantId);
    const sub = await trialFor(t.tenantId, 48);

    const now = new Date();
    const first = await runReminderScan(env, queues, now);
    expect(first.created).toBe(4); // 2 admins x (IN_APP + EMAIL)
    expect(first.deliveriesQueued).toBe(2);
    const rows = await remindersOf(t.tenantId);
    expect(rows).toHaveLength(4);
    expect(rows.every((n) => n.templateKey === 'trial_ending' && n.relatedId === sub.id)).toBe(
      true,
    );
    expect([...new Set(rows.map((n) => n.recipientUserId))].sort()).toEqual(
      [t.adminId, second.id].sort(),
    );
    expect(rows.filter((n) => n.channel === 'IN_APP').every((n) => n.status === 'SENT')).toBe(true);
    expect(rows.filter((n) => n.channel === 'EMAIL').every((n) => n.status === 'QUEUED')).toBe(
      true,
    );

    // Same day: the scan can run any number of times (retry, restart, manual) and adds nothing.
    for (const offsetHours of [0, 1, 5]) {
      const again = await runReminderScan(
        env,
        queues,
        new Date(now.getTime() + offsetHours * 60_000),
      );
      expect(again.created).toBe(0);
    }
    expect(await remindersOf(t.tenantId)).toHaveLength(4);
    // Already-queued emails are not queued twice either: BullMQ ignores the repeated job id.
    const jobs = await queues.delivery.getJobs([
      'waiting',
      'delayed',
      'active',
      'completed',
      'failed',
    ]);
    const mine = rows.filter((n) => n.channel === 'EMAIL').map((n) => n.id);
    expect(jobs.filter((j) => mine.includes(j.id ?? ''))).toHaveLength(2);

    // The next day is a new reminder (the trial still ends within 3 days).
    const tomorrow = new Date(now.getTime() + 24 * HOUR);
    const next = await runReminderScan(env, queues, tomorrow);
    expect(next.created).toBeGreaterThanOrEqual(4);
    expect((await remindersOf(t.tenantId)).length).toBe(8);
  });

  it('ignores trials ending later than 3 days, trials already over, paid subscriptions and closed or suspended tenants', async () => {
    const later = await newTenant(owner);
    await trialFor(later.tenantId, 24 * 5);
    const over = await newTenant(owner);
    await trialFor(over.tenantId, -2);
    const paid = await newTenant(owner);
    const plan = await trialPlan();
    await owner.subscription.create({
      data: {
        tenantId: paid.tenantId,
        planId: plan.id,
        status: 'ACTIVE',
        startsAt: new Date(Date.now() - HOUR),
        currentPeriodEnd: new Date(Date.now() + 24 * HOUR),
      },
    });
    const closed = await newTenant(owner, 'CLOSED');
    await trialFor(closed.tenantId, 24);
    const suspended = await newTenant(owner, 'SUSPENDED');
    await trialFor(suspended.tenantId, 24);

    await runReminderScan(env, queues, new Date());
    for (const t of [later, over, paid, closed, suspended]) {
      expect(await remindersOf(t.tenantId), t.tenantId).toHaveLength(0);
    }
    // The window is exactly what the scan documents.
    expect(REMINDER_WINDOWS).toEqual({
      trialWindowHours: 72,
      requestTtlHours: 24,
      requestWindowHours: 6,
      documentWindowDays: 14,
    });
  });
});

describe('support request nearing lapse', () => {
  const request = async (tenantId: string, staffId: string, ageHours: number) =>
    owner.supportAccessGrant.create({
      data: {
        tenantId,
        staffUserId: staffId,
        reason: 'synthetic reason text',
        requestedDurationMinutes: 30,
        requestedAt: new Date(Date.now() - ageHours * HOUR),
      },
    });

  it('reminds in the last 6 hours before the 24 h lapse; not before, not after, not once decided', async () => {
    const staff = await newStaff(owner);
    const fresh = await newTenant(owner);
    await request(fresh.tenantId, staff.id, 10); // lapses in 14 h
    const near = await newTenant(owner);
    const nearGrant = await request(near.tenantId, staff.id, 20); // lapses in 4 h
    const lapsed = await newTenant(owner);
    await request(lapsed.tenantId, staff.id, 25); // already lapsed
    const decided = await newTenant(owner);
    const g = await request(decided.tenantId, staff.id, 21);
    await owner.supportAccessGrant.update({
      where: { id: g.id },
      data: { status: 'DENIED', decidedById: decided.adminId, decidedAt: new Date() },
    });

    const now = new Date();
    await runReminderScan(env, queues, now);
    expect(await remindersOf(fresh.tenantId)).toHaveLength(0);
    expect(await remindersOf(lapsed.tenantId)).toHaveLength(0);
    expect(await remindersOf(decided.tenantId)).toHaveLength(0);
    const rows = await remindersOf(near.tenantId);
    expect(rows).toHaveLength(2);
    expect(
      rows.every(
        (n) => n.templateKey === 'support_request_lapsing' && n.relatedId === nearGrant.id,
      ),
    ).toBe(true);

    expect((await runReminderScan(env, queues, now)).created).toBe(0);
    expect(await remindersOf(near.tenantId)).toHaveLength(2);
  });
});

describe('schedule', () => {
  it('registers one repeatable daily job, and registering again does not duplicate it', async () => {
    await scheduleReminders(env, queues);
    await scheduleReminders(env, queues);
    const schedulers = await queues.reminders.getJobSchedulers();
    expect(schedulers).toHaveLength(1);
    expect(schedulers[0]).toMatchObject({
      key: 'daily-reminder-scan',
      pattern: '0 6 * * *',
      tz: 'UTC',
    });
  });
});
