/**
 * Due-date reminders: a repeatable BullMQ job (daily) finds trials ending within 3 days and support
 * requests about to lapse, and creates one notification per recipient per item per UTC day. The dedupe
 * key contains the day, so running the scan twice in a day (retry, restart, manual run) adds nothing.
 *
 * Documents (M28) whose review date is within 14 days (or passed in the last 30) are reminded once per
 * review date: the dedupe key carries the review date, not the day, so a document is not re-announced
 * every morning; moving the review date arms a new reminder. The recipient is the document's owner while
 * they are an active member, otherwise the workspace's client admins.
 */
import {
  listReminderCandidates,
  systemJobPayload,
  withTenantJob,
  TenantJobError,
  type ReminderCandidate,
  type TenantContext,
  type TenantDb,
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
  documentWindowDays: 14,
} as const;

const TEMPLATE_BY_KIND: Record<ReminderCandidate['kind'], TemplateKey> = {
  trial_ending: 'trial_ending',
  support_request_lapsing: 'support_request_lapsing',
  document_review_due: 'document_review_due',
};

const RELATED_TYPE: Record<ReminderCandidate['kind'], string> = {
  trial_ending: 'subscription',
  support_request_lapsing: 'support_access_grant',
  document_review_due: 'document',
};

/** The document owner while an active member; otherwise the client admins. */
async function recipientsFor(
  db: TenantDb,
  ctx: TenantContext,
  c: ReminderCandidate,
): Promise<string[]> {
  if (c.kind === 'document_review_due') {
    const doc = await db.document.findFirst({
      where: { tenantId: ctx.tenantId, id: c.itemId },
      select: { owner: { select: { userId: true, status: true } } },
    });
    if (doc?.owner?.status === 'ACTIVE') return [doc.owner.userId];
  }
  return clientAdminIds(db, ctx);
}

function dedupeKey(c: ReminderCandidate, day: string): string {
  return c.kind === 'document_review_due'
    ? `rem:${c.kind}:${c.itemId}:${c.dueAt.toISOString().slice(0, 10)}`
    : `rem:${c.kind}:${c.itemId}:${day}`;
}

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
        const recipients = await recipientsFor(db, ctx, c);
        return createNotifications(
          db,
          ctx,
          recipients.map((userId) => ({
            userId,
            template,
            channels: ['IN_APP', 'EMAIL'] as const,
            dedupe: dedupeKey(c, day),
            relatedType: RELATED_TYPE[c.kind],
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
