/**
 * D3 governance jobs and reminders in apps/worker.
 *
 *  - T08 (governance): the nightly job creates the retention review task, once, and the reminder
 *    scan then raises it.
 *  - T09 (breach): the 72 h detailed-report task is reminded at about 24 h and 6 h left, once per
 *    stage, and an open immediate-notice task is reminded.
 *  - Isolation: one job per active tenant; one tenant failing does not stop the others; payloads and
 *    notifications hold ids and fixed template text only (no incident, vendor or rule name).
 * All data is synthetic.
 */
import { randomUUID } from 'node:crypto';
import { createIncident, INCIDENT_TASKS } from '@dpdp/governance';
import { systemJobPayload, withTenantJob } from '@dpdp/database';
import type { OwnerClient } from '@dpdp/database/test-support';
import { seedMembership, seedUser } from '@dpdp/database/test-support';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { WorkerEnv } from '../src/env.js';
import { PermanentJobError } from '../src/errors.js';
import { fanOutGovernanceJobs, processGovernanceJob } from '../src/governance-jobs.js';
import { DEADLINE_KINDS, runGovernanceReminders } from '../src/governance-reminders.js';
import { GOVERNANCE_JOB_KINDS, type Queues } from '../src/queues.js';
import { TEMPLATES } from '../src/templates.js';
import {
  captureLogs,
  dumpQueues,
  newTenant,
  ownerClient,
  testEnv,
  testQueues,
  type TestTenant,
} from './support/helpers.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let owner: OwnerClient;
let env: WorkerEnv;
let queues: Queues;

beforeAll(() => {
  owner = ownerClient();
  env = testEnv();
  queues = testQueues(env);
});

/** Tenants created here. Their outbox rows are marked dispatched afterwards (see afterAll). */
const createdTenants: string[] = [];

afterAll(async () => {
  // The incidents above add `incident.created` outbox rows. Nothing here runs the relay, and the
  // relay tests in this package drain every undispatched row in the shared test database, so leaving
  // ours would change their counts. Mark them dispatched.
  await owner.outboxEvent.updateMany({
    where: { tenantId: { in: createdTenants }, dispatchedAt: null },
    data: { dispatchedAt: new Date() },
  });
  await queues.close();
  await owner.$disconnect();
});

/** A tenant with a CLIENT_ADMIN (from newTenant) and a PRIVACY_OFFICER. */
async function governanceTenant(): Promise<TestTenant & { officerId: string }> {
  const t = await newTenant(owner);
  createdTenants.push(t.tenantId);
  const officer = await seedUser(owner);
  await seedMembership(owner, t.tenantId, officer.id, 'PRIVACY_OFFICER');
  return { ...t, officerId: officer.id };
}

const remindersOf = (tenantId: string, kind?: string) =>
  owner.notification.findMany({
    where: {
      tenantId,
      dedupeKey: { startsWith: kind ? `rem:${kind}:` : 'rem:' },
    },
    orderBy: { createdAt: 'asc' },
  });

const jobIdFor = (kind: string, tenantId: string, now: Date) =>
  `${kind}-${tenantId}-${now.toISOString().slice(0, 10)}`;

/** Declares an incident through the real service, `awareHoursAgo` hours after the clock started. */
async function incident(t: TestTenant, awareHoursAgo: number, title: string, now = new Date()) {
  return withTenantJob(systemJobPayload(t.tenantId), (db, ctx) =>
    createIncident(
      db,
      ctx,
      { userId: t.adminId },
      {
        title,
        severity: 'HIGH',
        detected_at: new Date(now.getTime() - awareHoursAgo * HOUR).toISOString(),
        aware_at: new Date(now.getTime() - awareHoursAgo * HOUR).toISOString(),
        affected_principal_categories: [],
        data_element_ids: [],
      },
      now,
    ),
  );
}

describe('T09: breach reminders', () => {
  it('reminds at about 24 h and 6 h left, once per stage, and for the open immediate notice', async () => {
    const t = await governanceTenant();
    const now = new Date();
    // 49 h after awareness the 72 h report has 23 h left; 67 h after, 5 h left.
    const a = await incident(t, 49, 'Synthetic incident A', now);
    const b = await incident(t, 67, 'Synthetic incident B', now);
    // The service itself created the tasks the SQL looks for (guards the title coupling).
    const tasks = await owner.task.findMany({
      where: { tenantId: t.tenantId, sourceType: 'incident' },
      select: { title: true },
    });
    expect(tasks.map((x) => x.title)).toEqual(
      expect.arrayContaining([INCIDENT_TASKS.immediate, INCIDENT_TASKS.report]),
    );

    const first = await runGovernanceReminders(env, queues, { kinds: DEADLINE_KINDS, now });
    expect(first.created).toBeGreaterThanOrEqual(8); // 2 incidents x 2 recipients x (IN_APP + EMAIL)
    const day = await remindersOf(t.tenantId, 'breach_report_due_24h');
    const six = await remindersOf(t.tenantId, 'breach_report_due_6h');
    expect(day).toHaveLength(4);
    expect(six).toHaveLength(4);
    expect(day.every((n) => n.relatedType === 'incident' && n.relatedId === a.id)).toBe(true);
    expect(six.every((n) => n.relatedType === 'incident' && n.relatedId === b.id)).toBe(true);
    expect([...new Set(day.map((n) => n.recipientUserId))].sort()).toEqual(
      [t.adminId, t.officerId].sort(),
    );
    expect(day.every((n) => n.templateKey === 'breach_report_due_24h')).toBe(true);

    // The hourly scan can run again and again: nothing new within the same stage.
    for (const minutes of [0, 61, 122]) {
      const again = await runGovernanceReminders(env, queues, {
        kinds: DEADLINE_KINDS,
        now: new Date(now.getTime() + minutes * 60_000),
      });
      expect(again.created, `minute ${minutes}`).toBe(0);
    }

    // 18 h later incident A has 5 h left: its 6 h stage fires once, its 24 h stage is not repeated.
    const later = new Date(now.getTime() + 18 * HOUR);
    await runGovernanceReminders(env, queues, { kinds: DEADLINE_KINDS, now: later });
    expect(await remindersOf(t.tenantId, 'breach_report_due_6h')).toHaveLength(8);
    expect(await remindersOf(t.tenantId, 'breach_report_due_24h')).toHaveLength(4);
    await runGovernanceReminders(env, queues, { kinds: DEADLINE_KINDS, now: later });
    expect(await remindersOf(t.tenantId, 'breach_report_due_6h')).toHaveLength(8);

    // The daily pass (all kinds) also raises the immediate-notice task, once per day.
    const scanAt = new Date(now.getTime() + 60_000);
    await runGovernanceReminders(env, queues, { now: scanAt });
    const initial = await remindersOf(t.tenantId, 'breach_initial_notice');
    expect(initial).toHaveLength(8); // 2 incidents x 2 recipients x 2 channels
    await runGovernanceReminders(env, queues, { now: new Date(scanAt.getTime() + 60_000) });
    expect(await remindersOf(t.tenantId, 'breach_initial_notice')).toHaveLength(8);
  });

  it('stops reminding once the report task is done, and ignores incidents with more than a day left', async () => {
    const t = await governanceTenant();
    const now = new Date();
    const early = await incident(t, 10, 'Synthetic early incident', now); // 62 h left
    const done = await incident(t, 60, 'Synthetic done incident', now); // 12 h left, then done
    await owner.task.updateMany({
      where: { tenantId: t.tenantId, sourceId: done.id, title: INCIDENT_TASKS.report },
      data: { status: 'DONE', completedAt: now },
    });
    await runGovernanceReminders(env, queues, { kinds: DEADLINE_KINDS, now });
    expect(await remindersOf(t.tenantId)).toHaveLength(0);
    expect(early.id).not.toBe(done.id);
  });
});

describe('T08: nightly governance jobs', () => {
  it('creates the retention review task once, records the run, and the scan then reminds', async () => {
    const t = await governanceTenant();
    const now = new Date();
    const rule = await owner.retentionRule.create({
      data: {
        tenantId: t.tenantId,
        name: `Synthetic rule ${randomUUID().slice(0, 8)}`,
        trigger: 'FROM_COLLECTION',
        legalBasis: 'Synthetic policy for tests',
        reviewIntervalDays: 30,
        isActive: true,
        approvedById: t.adminId,
        approvedAt: new Date(now.getTime() - 31 * DAY),
      },
      select: { id: true },
    });

    const fan = await fanOutGovernanceJobs(env, queues, now);
    expect(fan.failedTenants).toBe(0);
    const job = await queues.governance.getJob(jobIdFor('retention-review', t.tenantId, now));
    expect(job).toBeTruthy();
    // Ids only: no name, no address.
    expect(Object.keys(job!.data).sort()).toEqual(['requestId', 'tenantId', 'triggeredBy']);

    const result = await processGovernanceJob(job!, now);
    expect(result).toEqual({ tasks_created: 1 });
    const tasks = await owner.task.findMany({
      where: { tenantId: t.tenantId, sourceType: 'retention_rule', sourceId: rule.id },
    });
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.status).toBe('OPEN');
    // It never deletes anything: it only creates the review task.
    expect(await processGovernanceJob(job!, now)).toEqual({ tasks_created: 0 });
    expect(await owner.task.count({ where: { tenantId: t.tenantId, sourceId: rule.id } })).toBe(1);

    const run = await owner.jobRun.findFirstOrThrow({
      where: { tenantId: t.tenantId, queue: 'governance', jobName: 'retention-review' },
    });
    expect(run.status).toBe('SUCCEEDED');
    expect(run.error).toBeNull();
    expect(run.payloadSummary).toEqual({ tasks_created: 0 }); // the latest (second) run

    await runGovernanceReminders(env, queues, { now: new Date(now.getTime() + 60_000) });
    const reminders = await remindersOf(t.tenantId, 'retention_review_due');
    expect(reminders).toHaveLength(4);
    expect(reminders.every((n) => n.relatedType === 'retention_rule')).toBe(true);
    expect(reminders.every((n) => n.relatedId === rule.id)).toBe(true);
  });

  it('runs all three kinds per active tenant and reminds for vendor reviews and overdue findings', async () => {
    const t = await governanceTenant();
    const now = new Date();
    const vendor = await owner.vendor.create({
      data: {
        tenantId: t.tenantId,
        name: `Synthetic vendor ${randomUUID().slice(0, 8)}`,
        role: 'DATA_PROCESSOR',
        status: 'ACTIVE',
        nextReviewAt: new Date(now.getTime() - DAY),
      },
      select: { id: true },
    });
    const overdue = await owner.finding.create({
      data: {
        tenantId: t.tenantId,
        title: 'Synthetic overdue finding',
        description: 'Synthetic',
        severity: 'HIGH',
        status: 'REMEDIATION',
        dueAt: new Date(now.getTime() - 2 * DAY),
        createdById: t.adminId,
      },
      select: { id: true },
    });
    const closed = await owner.finding.create({
      data: {
        tenantId: t.tenantId,
        title: 'Synthetic closed finding',
        description: 'Synthetic',
        severity: 'LOW',
        status: 'CLOSED',
        dueAt: new Date(now.getTime() - 2 * DAY),
        createdById: t.adminId,
      },
      select: { id: true },
    });

    await fanOutGovernanceJobs(env, queues, now);
    for (const kind of GOVERNANCE_JOB_KINDS) {
      const job = await queues.governance.getJob(jobIdFor(kind, t.tenantId, now));
      expect(job, kind).toBeTruthy();
      await processGovernanceJob(job!, now);
    }
    const runs = await owner.jobRun.findMany({ where: { tenantId: t.tenantId } });
    expect(runs.map((r) => r.jobName).sort()).toEqual([...GOVERNANCE_JOB_KINDS].sort());
    expect(runs.every((r) => r.status === 'SUCCEEDED')).toBe(true);

    await runGovernanceReminders(env, queues, { now: new Date(now.getTime() + 60_000) });
    const v = await remindersOf(t.tenantId, 'vendor_review_due');
    expect(v).toHaveLength(4);
    expect(v.every((n) => n.relatedId === vendor.id)).toBe(true);
    const f = await remindersOf(t.tenantId, 'finding_remediation_overdue');
    expect(f).toHaveLength(4);
    expect(f.every((n) => n.relatedId === overdue.id)).toBe(true);
    expect(f.some((n) => n.relatedId === closed.id)).toBe(false);
  });
});

describe('isolation and failure handling', () => {
  it('adds jobs only for active tenants, and one tenant failing does not stop the others', async () => {
    const good = await governanceTenant();
    const bad = await governanceTenant();
    const closed = await newTenant(owner, 'CLOSED');
    const suspended = await newTenant(owner, 'SUSPENDED');
    const now = new Date();
    const real = queues.governance;
    const failing = {
      governance: {
        add: (name: string, data: { tenantId: string }, opts: unknown) => {
          if (data.tenantId === bad.tenantId) return Promise.reject(new Error('redis down'));
          return real.add(name, data, opts as never);
        },
      },
    } as unknown as Pick<Queues, 'governance'>;

    const logs = captureLogs();
    const outcome = await fanOutGovernanceJobs(env, failing, now).finally(logs.stop);
    expect(outcome.failedTenants).toBeGreaterThanOrEqual(1);
    expect(logs.lines.join('\n')).toContain('governance_fanout_failed');
    expect(logs.lines.join('\n')).not.toContain('redis down');
    for (const kind of GOVERNANCE_JOB_KINDS) {
      expect(await real.getJob(jobIdFor(kind, good.tenantId, now)), kind).toBeTruthy();
      expect(await real.getJob(jobIdFor(kind, bad.tenantId, now)), kind).toBeFalsy();
      expect(await real.getJob(jobIdFor(kind, closed.tenantId, now)), kind).toBeFalsy();
      expect(await real.getJob(jobIdFor(kind, suspended.tenantId, now)), kind).toBeFalsy();
    }
    // A second fan-out the same day adds nothing new (job ids carry the day) and now covers the tenant
    // that failed before.
    await fanOutGovernanceJobs(env, queues, now);
    expect(await real.getJob(jobIdFor('vendor-review', bad.tenantId, now))).toBeTruthy();
    const count = (
      await real.getJobs(['waiting', 'delayed', 'completed', 'failed', 'active'])
    ).filter((j) => j.id === jobIdFor('vendor-review', good.tenantId, now));
    expect(count).toHaveLength(1);
  });

  it('refuses a job for a tenant that closed after it was queued, without touching other tenants', async () => {
    const closing = await governanceTenant();
    const other = await governanceTenant();
    const now = new Date();
    await fanOutGovernanceJobs(env, queues, now);
    await owner.tenant.update({ where: { id: closing.tenantId }, data: { status: 'CLOSED' } });

    const job = await queues.governance.getJob(jobIdFor('vendor-review', closing.tenantId, now));
    await expect(processGovernanceJob(job!, now)).rejects.toBeInstanceOf(PermanentJobError);
    const fine = await queues.governance.getJob(jobIdFor('vendor-review', other.tenantId, now));
    await expect(processGovernanceJob(fine!, now)).resolves.toEqual({ tasks_created: 0 });
  });

  it('keeps names, titles and addresses out of queues, notifications and job rows', async () => {
    const t = await governanceTenant();
    const now = new Date();
    const secret = `Secret-Name-${randomUUID().slice(0, 8)}`;
    await incident(t, 49, secret, now);
    await owner.vendor.create({
      data: {
        tenantId: t.tenantId,
        name: `${secret}-vendor`,
        role: 'DATA_PROCESSOR',
        status: 'ACTIVE',
        nextReviewAt: new Date(now.getTime() - DAY),
      },
    });
    await fanOutGovernanceJobs(env, queues, now);
    for (const kind of GOVERNANCE_JOB_KINDS) {
      const job = await queues.governance.getJob(jobIdFor(kind, t.tenantId, now));
      await processGovernanceJob(job!, now);
    }
    await runGovernanceReminders(env, queues, { now: new Date(now.getTime() + 60_000) });

    const notifications = JSON.stringify(await remindersOf(t.tenantId));
    const runs = JSON.stringify(await owner.jobRun.findMany({ where: { tenantId: t.tenantId } }));
    const queued = await dumpQueues(queues);
    const govJobs = JSON.stringify(
      (await queues.governance.getJobs(['waiting', 'completed', 'failed', 'delayed'])).map(
        (j) => j.data,
      ),
    );
    for (const text of [notifications, runs, queued, govJobs]) {
      expect(text).not.toContain(secret);
      expect(text).not.toContain(t.adminEmail);
    }
    expect(notifications).toContain('breach_report_due_24h');
  });

  it('templates carry a category and a link only', () => {
    for (const key of [
      'breach_initial_notice',
      'breach_report_due_24h',
      'breach_report_due_6h',
      'retention_review_due',
      'vendor_review_due',
      'finding_remediation_overdue',
    ] as const) {
      const tpl = TEMPLATES[key];
      expect(tpl.body.match(/\{[a-z]+\}/g), key).toEqual(['{link}']);
      expect(tpl.path).toMatch(/^\/[a-z/-]+$/);
    }
  });
});
