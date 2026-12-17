/**
 * Due-date reminders: a repeatable BullMQ job (daily) finds trials ending within 3 days and support
 * requests about to lapse, and creates one notification per recipient per item per UTC day. The dedupe
 * key contains the day, so running the scan twice in a day (retry, restart, manual run) adds nothing.
 */
import {
  listReminderCandidates,
  systemJobPayload,
  withTenantJob,
  TenantJobError,
  type ReminderCandidate,
} from '@dpdp/database';
import type { WorkerEnv } from './env.js';
import { log } from './log.js';
import { clientAdminIds, createNotifications } from './notify.js';
import { QUEUES, deliveryJobOptions, type Queues } from './queues.js';
import type { TemplateKey } from './templates.js';

/** Trials ending within 3 days; a request lapses after 24 h, and is reminded in its last 6 h. */
export const REMINDER_WINDOWS = {
  trialWindowHours: 72,
  requestTtlHours: 24,
  requestWindowHours: 6,
} as const;

const TEMPLATE_BY_KIND: Record<ReminderCandidate['kind'], TemplateKey> = {
  trial_ending: 'trial_ending',
  support_request_lapsing: 'support_request_lapsing',
};

export interface ReminderOutcome {
  candidates: number;
  created: number;
  deliveriesQueued: number;
}

export async function runReminderScan(
  env: WorkerEnv,
  queues: Queues,
  now: Date = new Date(),
): Promise<ReminderOutcome> {
  const day = now.toISOString().slice(0, 10);
  const candidates = await listReminderCandidates(now, REMINDER_WINDOWS);
  const outcome: ReminderOutcome = {
    candidates: candidates.length,
    created: 0,
    deliveriesQueued: 0,
  };
  for (const c of candidates) {
    const payload = systemJobPayload(c.tenantId);
    const template = TEMPLATE_BY_KIND[c.kind];
    try {
      const result = await withTenantJob(payload, async (db, ctx) => {
        const admins = await clientAdminIds(db, ctx);
        return createNotifications(
          db,
          ctx,
          admins.map((userId) => ({
            userId,
            template,
            channels: ['IN_APP', 'EMAIL'] as const,
            dedupe: `rem:${c.kind}:${c.itemId}:${day}`,
            relatedType: c.kind === 'trial_ending' ? 'subscription' : 'support_access_grant',
            relatedId: c.itemId,
          })),
          now,
        );
      });
      outcome.created += result.created;
      for (const id of result.pendingEmailIds) {
        await queues.delivery.add(
          'send-email',
          { ...payload, notificationId: id },
          deliveryJobOptions(env, id),
        );
        outcome.deliveriesQueued += 1;
      }
    } catch (err) {
      if (err instanceof TenantJobError && err.code === 'tenant_closed') continue;
      // One tenant failing must not stop the others; the next daily run (or a retry) picks it up.
      log('error', 'reminder_failed', {
        tenantId: c.tenantId,
        kind: c.kind,
        code: err instanceof TenantJobError ? err.code : 'internal_error',
      });
    }
  }
  return outcome;
}

export const REMINDER_JOB = {
  queue: QUEUES.reminders,
  name: 'reminder-scan',
  scheduler: 'daily-reminder-scan',
} as const;

export async function scheduleReminders(env: WorkerEnv, queues: Queues): Promise<void> {
  await queues.reminders.upsertJobScheduler(
    REMINDER_JOB.scheduler,
    { pattern: env.REMINDER_CRON, tz: 'UTC' },
    {
      name: REMINDER_JOB.name,
      data: {},
      opts: { attempts: 3, backoff: { type: 'exponential', delay: 60_000 }, removeOnComplete: 30 },
    },
  );
}
