/**
 * M15/M16 deadlines (needs D1 review: new job in the worker). An hourly BullMQ job finds open
 * grievances and rights requests that are due soon or overdue and, per item, inside withTenantJob:
 *
 *   - sends ONE reminder to the assignee (client admins when nobody is assigned) when the due date is
 *     7 days away, and ONE when it is 1 day away. Only the tightest threshold already crossed is sent,
 *     so an item first seen 20 hours before its deadline gets the 1-day reminder, not a false "7 days".
 *   - when the due date has passed, escalates the item once: is_escalated (and escalated_at for a
 *     grievance), a case-event row (actor SYSTEM), an audit event and the `*.status_changed` outbox
 *     event (from and to status are equal; an escalation keeps the status), plus one "overdue" notice.
 *
 * Idempotent: notifications are deduplicated by (case, threshold, recipient, channel) through
 * notifications.dedupe_key, and an escalated item is never escalated again. Running the job twice, or
 * two overlapping runs, adds nothing. Rights requests without a due_at (SLA not configured) are never
 * touched. Notification text is fixed (templates.ts): no names, no case content.
 */
import {
  listCaseDueCandidates,
  systemJobPayload,
  withTenantJob,
  writeAuditEvent,
  TenantJobError,
  type CaseDueCandidate,
  type GrievanceStatus,
  type PrivacyRequestStatus,
  type TenantContext,
  type TenantDb,
} from '@dpdp/database';
import { EVENT_VERSIONS, type EventType } from '@dpdp/shared-types';
import type { WorkerEnv } from './env.js';
import { log } from './log.js';
import { clientAdminIds, createNotifications } from './notify.js';
import { QUEUES, deliveryJobOptions, type Queues } from './queues.js';
import type { TemplateKey } from './templates.js';

const DAY_MS = 24 * 3_600_000;
/** Reminder thresholds, tightest first. */
const THRESHOLDS = [
  { key: '1d', ms: DAY_MS, template: 'grievance_due_1d' },
  { key: '7d', ms: 7 * DAY_MS, template: 'grievance_due_7d' },
] as const satisfies readonly { key: string; ms: number; template: TemplateKey }[];
/** Looks this far ahead for candidates. */
export const CASE_WINDOW_DAYS = 7;

export interface CaseDeadlineOutcome {
  candidates: number;
  reminders: number;
  escalated: number;
  deliveriesQueued: number;
}

interface Open {
  id: string;
  status: string;
  dueAt: Date | null;
  assigneeUserId: string | null;
  isEscalated: boolean;
  subjectId: string | null;
}

async function recipients(db: TenantDb, ctx: TenantContext, assignee: string | null) {
  return assignee ? [assignee] : clientAdminIds(db, ctx);
}

async function emitStatusChanged(
  db: TenantDb,
  ctx: TenantContext,
  type: Extract<EventType, 'grievance.status_changed' | 'privacy_request.status_changed'>,
  aggregateType: string,
  row: Open,
) {
  await db.outboxEvent.create({
    data: {
      tenantId: ctx.tenantId,
      eventType: type,
      aggregateType,
      aggregateId: row.id,
      payload: {
        version: EVENT_VERSIONS[type],
        actor: { type: 'SYSTEM', id: null },
        subject_ref: row.subjectId,
        data: { case_id: row.id, from_status: row.status, to_status: row.status },
      },
    },
  });
}

export async function runCaseDeadlineScan(
  env: WorkerEnv,
  queues: Queues,
  now: Date = new Date(),
): Promise<CaseDeadlineOutcome> {
  const candidates = await listCaseDueCandidates(now, CASE_WINDOW_DAYS);
  const outcome: CaseDeadlineOutcome = {
    candidates: candidates.length,
    reminders: 0,
    escalated: 0,
    deliveriesQueued: 0,
  };
  for (const c of candidates) {
    const payload = systemJobPayload(c.tenantId);
    try {
      const result = await withTenantJob(payload, (db, ctx) => processCandidate(db, ctx, c, now));
      outcome.reminders += result.reminders;
      outcome.escalated += result.escalated ? 1 : 0;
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
      // One failing item must not stop the others; the next hourly run retries it.
      log('error', 'case_deadline_failed', {
        tenantId: c.tenantId,
        kind: c.kind,
        code: err instanceof TenantJobError ? err.code : 'internal_error',
      });
    }
  }
  return outcome;
}

async function processCandidate(
  db: TenantDb,
  ctx: TenantContext,
  c: CaseDueCandidate,
  now: Date,
): Promise<{ reminders: number; escalated: boolean; pendingEmailIds: string[] }> {
  const grievance = c.kind === 'grievance';
  const row: Open | null = grievance
    ? await db.grievance.findFirst({
        where: { id: c.itemId, tenantId: ctx.tenantId },
        select: {
          id: true,
          status: true,
          dueAt: true,
          assigneeUserId: true,
          isEscalated: true,
          subjectId: true,
        },
      })
    : await db.privacyRequest.findFirst({
        where: { id: c.itemId, tenantId: ctx.tenantId },
        select: {
          id: true,
          status: true,
          dueAt: true,
          assigneeUserId: true,
          isEscalated: true,
          subjectId: true,
        },
      });
  const done = grievance ? ['RESOLVED', 'CLOSED'] : ['RESPONDED', 'CLOSED'];
  const none = { reminders: 0, escalated: false, pendingEmailIds: [] as string[] };
  // Re-read inside the tenant transaction: the candidate list can be stale.
  if (!row || !row.dueAt || done.includes(row.status)) return none;

  const to = await recipients(db, ctx, row.assigneeUserId);
  const kind = grievance ? 'grievance' : 'privacy_request';
  const notify = (template: TemplateKey, key: string) =>
    createNotifications(
      db,
      ctx,
      to.map((userId) => ({
        userId,
        template,
        channels: ['IN_APP', 'EMAIL'] as const,
        dedupe: `case:${kind}:${row.id}:${key}`,
        relatedType: kind,
        relatedId: row.id,
      })),
      now,
    );

  const remaining = row.dueAt.getTime() - now.getTime();
  if (remaining > 0) {
    // Rights requests are only flagged when overdue; reminders are a grievance feature (M16).
    const threshold = grievance ? THRESHOLDS.find((t) => remaining <= t.ms) : undefined;
    if (!threshold) return none;
    const r = await notify(threshold.template, threshold.key);
    return { reminders: r.created, escalated: false, pendingEmailIds: r.pendingEmailIds };
  }

  if (row.isEscalated) return none; // already escalated: nothing more to do, no repeat notice
  // Compare-and-set: two overlapping runs cannot both escalate.
  const flagged = grievance
    ? await db.grievance.updateMany({
        where: { id: row.id, tenantId: ctx.tenantId, isEscalated: false },
        data: { isEscalated: true, escalatedAt: now },
      })
    : await db.privacyRequest.updateMany({
        where: { id: row.id, tenantId: ctx.tenantId, isEscalated: false },
        data: { isEscalated: true },
      });
  if (flagged.count !== 1) return none;

  if (grievance) {
    await db.grievanceEvent.create({
      data: {
        tenantId: ctx.tenantId,
        grievanceId: row.id,
        fromStatus: row.status as GrievanceStatus,
        toStatus: row.status as GrievanceStatus,
        eventType: 'ESCALATED',
        actorType: 'SYSTEM',
      },
    });
  } else {
    await db.privacyRequestEvent.create({
      data: {
        tenantId: ctx.tenantId,
        requestId: row.id,
        fromStatus: row.status as PrivacyRequestStatus,
        toStatus: row.status as PrivacyRequestStatus,
        eventType: 'ESCALATED',
        actorType: 'SYSTEM',
      },
    });
  }
  await emitStatusChanged(
    db,
    ctx,
    grievance ? 'grievance.status_changed' : 'privacy_request.status_changed',
    kind,
    row,
  );
  await writeAuditEvent(db, ctx, {
    action: `${kind}.escalated_overdue`,
    targetType: kind,
    targetId: row.id,
    metadata: { status: row.status },
  });
  const r = await notify(grievance ? 'grievance_overdue' : 'request_overdue', 'overdue');
  return { reminders: 0, escalated: true, pendingEmailIds: r.pendingEmailIds };
}

export const CASE_DEADLINE_JOB = {
  queue: QUEUES.reminders,
  name: 'case-deadline-scan',
  scheduler: 'hourly-case-deadline-scan',
} as const;

export async function scheduleCaseDeadlines(env: WorkerEnv, queues: Queues): Promise<void> {
  await queues.reminders.upsertJobScheduler(
    CASE_DEADLINE_JOB.scheduler,
    { pattern: env.CASE_DEADLINE_CRON, tz: 'UTC' },
    {
      name: CASE_DEADLINE_JOB.name,
      data: {},
      opts: { attempts: 3, backoff: { type: 'exponential', delay: 60_000 }, removeOnComplete: 30 },
    },
  );
}
