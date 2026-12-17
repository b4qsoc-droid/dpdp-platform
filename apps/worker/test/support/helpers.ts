import { randomBytes, randomUUID } from 'node:crypto';
import type { Mailer, MailMessage } from '@dpdp/auth';
import {
  createOwnerClient,
  seedMembership,
  seedPlatformStaff,
  seedTenant,
  seedUser,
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
