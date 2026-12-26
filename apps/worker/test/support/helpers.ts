import { randomBytes, randomUUID } from 'node:crypto';
import type { Mailer, MailMessage } from '@dpdp/auth';
import {
  auditSafeSuffix,
  createOwnerClient,
  seedMembership,
  seedPlatformStaff,
  seedTenant,
  seedUser,
  seedVerifiedControl,
  type OwnerClient,
} from '@dpdp/database/test-support';
import type { Queue } from 'bullmq';
import { inject } from 'vitest';
import { redisConnection } from '../../src/connection.js';
import { loadWorkerEnv, type WorkerEnv } from '../../src/env.js';
import { createQueues, type Queues } from '../../src/queues.js';
import { setLogSink } from '../../src/log.js';

export function ownerClient(): OwnerClient {
  return createOwnerClient(inject('dbUrls').owner);
}

/** A worker environment for tests: its own queue prefix, fast backoffs, Mailpit SMTP. */
export function testEnv(overrides: Record<string, string> = {}): WorkerEnv {
  return loadWorkerEnv({
    REDIS_URL: inject('redisUrl'),
    APP_BASE_URL: 'http://localhost:3000',
    SMTP_HOST: process.env.SMTP_HOST ?? 'localhost',
    SMTP_PORT: process.env.SMTP_PORT ?? '11025',
    SMTP_FROM: 'DPDP Platform <no-reply@example.test>',
    WORKER_QUEUE_PREFIX: `t${randomBytes(4).toString('hex')}`,
    WORKER_CONCURRENCY: '4',
    RELAY_BATCH_SIZE: '10',
    RELAY_MAX_ATTEMPTS: '3',
    RELAY_BASE_DELAY_MS: '1000',
    RELAY_MAX_DELAY_MS: '8000',
    CONSUMER_ATTEMPTS: '3',
    CONSUMER_BACKOFF_MS: '50',
    DELIVERY_ATTEMPTS: '3',
    DELIVERY_BACKOFF_MS: '50',
    ...overrides,
  });
}

export function testQueues(env: WorkerEnv): Queues {
  return createQueues(env, redisConnection(env.REDIS_URL));
}

/** Records every message; can be told to fail the next N sends with a library-style error. */
export class FakeMailer implements Mailer {
  readonly sent: MailMessage[] = [];
  private failures: { remaining: number; make: () => Error } | null = null;
  attempts = 0;

  failNext(times: number, make: () => Error): void {
    this.failures = { remaining: times, make };
  }

  failForever(make: () => Error): void {
    this.failures = { remaining: Number.POSITIVE_INFINITY, make };
  }

  async send(message: MailMessage): Promise<void> {
    this.attempts += 1;
    if (this.failures && this.failures.remaining > 0) {
      this.failures.remaining -= 1;
      throw this.failures.make();
    }
    this.sent.push(message);
  }
}

/** An error shaped like nodemailer's, whose MESSAGE carries an address (it must never be kept). */
export function smtpConnectionError(address: string): Error {
  return Object.assign(new Error(`connect ECONNREFUSED while sending to <${address}>`), {
    code: 'ECONNECTION',
  });
}

export const uniqueEmail = (label: string) =>
  `${label}-${randomBytes(4).toString('hex')}@example.test`;

export interface TestTenant {
  tenantId: string;
  adminId: string;
  adminEmail: string;
}

/** A tenant (ACTIVE) with one CLIENT_ADMIN. Emails are synthetic. */
export async function newTenant(
  owner: OwnerClient,
  status: Parameters<typeof seedTenant>[2] = 'ACTIVE',
): Promise<TestTenant> {
  const admin = await seedUser(owner);
  const tenant = await seedTenant(owner, admin.id, status);
  await seedMembership(owner, tenant.id, admin.id, 'CLIENT_ADMIN');
  const row = await owner.user.findUniqueOrThrow({
    where: { id: admin.id },
    select: { email: true },
  });
  return { tenantId: tenant.id, adminId: admin.id, adminEmail: row.email };
}

export async function addAdmin(
  owner: OwnerClient,
  tenantId: string,
): Promise<{ id: string; email: string }> {
  const user = await seedUser(owner);
  await seedMembership(owner, tenantId, user.id, 'CLIENT_ADMIN');
  const row = await owner.user.findUniqueOrThrow({
    where: { id: user.id },
    select: { email: true },
  });
  return { id: user.id, email: row.email };
}

export async function newStaff(owner: OwnerClient): Promise<{ id: string; email: string }> {
  const user = await seedUser(owner);
  await seedPlatformStaff(owner, user.id, 'SUPPORT');
  const row = await owner.user.findUniqueOrThrow({
    where: { id: user.id },
    select: { email: true },
  });
  return { id: user.id, email: row.email };
}

/** Inserts an outbox event the way a producer would have (owner role; the shape is the envelope). */
export async function emit(
  owner: OwnerClient,
  tenantId: string,
  type: string,
  data: Record<string, string | number | boolean | null>,
  actor: { type: string; id: string | null } = { type: 'USER', id: null },
  aggregateId: string = randomUUID(),
): Promise<string> {
  const row = await owner.outboxEvent.create({
    data: {
      tenantId,
      eventType: type,
      aggregateType: type.split('.')[0]!,
      aggregateId,
      payload: { version: 1, actor, subject_ref: null, data },
    },
    select: { id: true },
  });
  return row.id;
}

/**
 * Marks every pending outbox event dispatched, so the next `relayOnce` starts from an empty queue.
 * Test files run one after another against one shared database, and several of them leave events
 * behind that nothing relays (a test that calls `processEvent` directly, `report.ready`, ...). The
 * relay claims the oldest events first, so leftovers can crowd a later file's events out of its batch.
 * This is an ordinary owner-role update of `dispatched_at`; no trigger, policy or constraint is
 * bypassed. Dead-lettered events are left alone: the relay never claims them.
 */
export async function clearPendingOutbox(owner: OwnerClient): Promise<number> {
  const { count } = await owner.outboxEvent.updateMany({
    where: { dispatchedAt: null, deadLetteredAt: null },
    data: { dispatchedAt: new Date() },
  });
  return count;
}

export async function waitFor<T>(
  probe: () => Promise<T | null | undefined | false>,
  what: string,
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/**
 * Waits until the job is in the failed set, then reads it. Read in this order on purpose: `getJob`
 * returns a snapshot of the job hash, while `isFailed()` asks Redis for the current state. Checking
 * `isFailed()` on a job fetched while it was still waiting or active can answer true for a snapshot
 * taken before the failure, whose `failedReason` and `attemptsMade` are still empty. BullMQ moves a job
 * to the failed set and writes its reason in one Lua script (moveToFinished), so a read made after
 * the failed state is seen always has them.
 */
export async function failedJob(queue: Queue, jobId: string, timeoutMs?: number) {
  await waitFor(
    async () => (await queue.getJobState(jobId)) === 'failed',
    `job ${jobId} to fail`,
    timeoutMs,
  );
  const job = await queue.getJob(jobId);
  if (!job) throw new Error(`job ${jobId} disappeared after failing`);
  return job;
}

/** Everything the queues hold, as JSON, for "no address anywhere" checks. */
export async function dumpQueues(queues: Queues): Promise<string> {
  const parts: string[] = [];
  for (const q of [queues.events, queues.delivery, queues.reminders] as Queue[]) {
    const jobs = await q.getJobs([
      'waiting',
      'active',
      'completed',
      'failed',
      'delayed',
      'prioritized',
    ]);
    for (const job of jobs) {
      parts.push(
        JSON.stringify({
          name: job.name,
          data: job.data,
          opts: job.opts,
          failedReason: job.failedReason,
          stack: job.stacktrace,
        }),
      );
    }
  }
  return parts.join('\n');
}

/** Collects log lines while a test runs. */
export function captureLogs(): { lines: string[]; stop: () => void } {
  const lines: string[] = [];
  const stop = setLogSink((l) => lines.push(l));
  return { lines, stop };
}

export interface SeededAssessment {
  assessmentId: string;
  catalogueLabel: string;
  controls: { id: string; code: string }[];
}

/**
 * A synthetic APPROVED catalogue version, an assessment and one control per given status, all inserted as
 * the owner role (the engine's own API is covered by the auth tests). Titles are placeholders; the first
 * control's title starts with `=` to prove that exports neutralise spreadsheet formulas.
 */
export async function seedAssessment(
  owner: OwnerClient,
  tenantId: string,
  userId: string,
  // Not EXPIRED: a control reaches EXPIRED only from a real verification (database guard).
  statuses: ('UNKNOWN' | 'GAP' | 'PARTIAL' | 'IN_REVIEW' | 'VERIFIED' | 'FAILED')[],
): Promise<SeededAssessment> {
  const s = auditSafeSuffix();
  const framework = await owner.regulatoryFramework.create({
    data: { code: `TEST-FW-${s}`, name: 'Synthetic framework' },
  });
  const version = await owner.catalogueVersion.create({
    data: {
      frameworkId: framework.id,
      version: `0.0.${s}`,
      status: 'DRAFT',
      legalSourceNote: 'Synthetic test data. Not a legal source.',
    },
  });
  const controls: SeededAssessment['controls'] = [];
  const definitions: string[] = [];
  for (const [i] of statuses.entries()) {
    const code = `TEST-CTL-${i + 1}`;
    const definition = await owner.controlDefinition.create({
      data: {
        catalogueVersionId: version.id,
        code,
        title:
          i === 0 ? '=HYPERLINK("http://example.invalid","click")' : `Synthetic control ${i + 1}`,
        description: 'Synthetic.',
        category: 'TEST_CATEGORY',
        evidenceCriteria: [],
        isMandatory: true,
        sortOrder: i,
      },
    });
    definitions.push(definition.id);
  }
  await owner.catalogueVersion.update({
    where: { id: version.id },
    data: { status: 'APPROVED', approvedById: userId, approvedAt: new Date() },
  });
  const assessment = await owner.assessment.create({
    data: {
      tenantId,
      catalogueVersionId: version.id,
      type: 'DPDP_READINESS',
      status: 'IN_PROGRESS',
      title: 'Synthetic assessment',
      startedById: userId,
    },
  });
  for (const [i, status] of statuses.entries()) {
    const control = await owner.control.create({
      data: {
        tenantId,
        assessmentId: assessment.id,
        controlDefinitionId: definitions[i]!,
        applicability: 'APPLICABLE',
        // A control cannot be created VERIFIED (database guard): it is verified below, through review.
        status: status === 'VERIFIED' ? 'IN_REVIEW' : status,
      },
    });
    if (status === 'VERIFIED') await seedVerifiedControl(owner, control.id, userId);
    controls.push({ id: control.id, code: `TEST-CTL-${i + 1}` });
  }
  return {
    assessmentId: assessment.id,
    catalogueLabel: `${framework.code} version ${version.version}`,
    controls,
  };
}

/** A QUEUED report snapshot, as POST /reports would have recorded it. */
export async function queueReport(
  owner: OwnerClient,
  tenantId: string,
  requestedById: string,
  type: 'READINESS' | 'CONTROL_MATRIX' | 'TASK_REGISTER' | 'AUDIT_LOG',
  parameters: Record<string, string | null> = {},
): Promise<string> {
  const row = await owner.reportSnapshot.create({
    data: {
      tenantId,
      reportType: type,
      format: type === 'READINESS' ? 'PDF' : 'CSV',
      status: 'QUEUED',
      parameters,
      requestedById,
    },
    select: { id: true },
  });
  return row.id;
}

/** The job argument BullMQ would hand to a processor. */
export function fakeJob<T extends { tenantId: string }>(
  data: T,
  id: string,
  attemptsMade = 0,
  attempts = 3,
) {
  return {
    data: { requestId: null, triggeredBy: null, ...data },
    id,
    attemptsMade,
    opts: { attempts },
  };
}
