/**
 * Outbox event consumer: maps an event to notification rows (docs/events.md section 7) and queues the
 * email deliveries. Runs inside withTenantJob, so every query is under the event's tenant. It is
 * idempotent: a retry or a second delivery of the same event creates no second notification.
 */
import { applyEvidenceInvalidation, type EvidencePort } from '@dpdp/compliance';
import { isUuid, withTenantJob, type TenantContext, type TenantDb } from '@dpdp/database';
import type { Job } from 'bullmq';
import type { WorkerEnv } from './env.js';
import { applyErasureApproved, type ErasureHandoffOutcome } from './erasure-handoff.js';
import { PermanentJobError, toSafeError } from './errors.js';
import { recordJobRun } from './job-runs.js';
import { clientAdminIds, createNotifications, type NotifySpec } from './notify.js';
import { enqueueWebhookJobs, planWebhookDeliveries } from './webhooks.js';
import {
  QUEUES,
  deliveryJobOptions,
  reportJobOptions,
  type EventJobData,
  type Queues,
} from './queues.js';
import { jobScope } from './scope.js';
import { SUSPENSION_LABELS, suspensionTemplateKey, type SuspensionCategory } from './templates.js';

interface StoredEvent {
  id: string;
  eventType: string;
  payload: unknown;
}

function field(obj: unknown, key: string): unknown {
  return typeof obj === 'object' && obj !== null
    ? (obj as Record<string, unknown>)[key]
    : undefined;
}

/** Who is told about this event, and how. Unknown event types are not notified. */
async function specsFor(
  db: TenantDb,
  ctx: TenantContext,
  event: StoredEvent,
): Promise<NotifySpec[]> {
  const actor = field(event.payload, 'actor');
  const actorId = field(actor, 'id');
  const actorUser = field(actor, 'type') === 'USER' && isUuid(actorId) ? actorId : null;
  const data = field(event.payload, 'data');
  const base = (template: NotifySpec['template']) => `evt:${event.id}:${template}`;

  switch (event.eventType) {
    case 'tenant.created':
      return actorUser
        ? [
            {
              userId: actorUser,
              template: 'workspace_ready',
              channels: ['IN_APP', 'EMAIL'],
              dedupe: base('workspace_ready'),
              relatedType: 'tenant',
              relatedId: ctx.tenantId,
            },
          ]
        : [];
    case 'invitation.created': {
      const invitationId = field(data, 'invitation_id');
      const admins = (await clientAdminIds(db, ctx)).filter((id) => id !== actorUser);
      return admins.map((userId) => ({
        userId,
        template: 'invitation_issued' as const,
        channels: ['IN_APP'] as const,
        dedupe: base('invitation_issued'),
        ...(isUuid(invitationId) ? { relatedType: 'invitation', relatedId: invitationId } : {}),
      }));
    }
    case 'tenant.suspended': {
      // Only the fixed category is ever read from the event; an unknown value becomes OTHER.
      const raw = field(data, 'reason_category');
      const category: SuspensionCategory =
        typeof raw === 'string' && Object.hasOwn(SUSPENSION_LABELS, raw)
          ? (raw as SuspensionCategory)
          : 'OTHER';
      const template = suspensionTemplateKey(category);
      const admins = await clientAdminIds(db, ctx);
      return admins.map((userId) => ({
        userId,
        template,
        channels: ['IN_APP', 'EMAIL'] as const,
        dedupe: base(template),
        relatedType: 'tenant',
        relatedId: ctx.tenantId,
      }));
    }
    case 'tenant.reactivated': {
      const admins = await clientAdminIds(db, ctx);
      return admins.map((userId) => ({
        userId,
        template: 'workspace_reactivated' as const,
        channels: ['IN_APP', 'EMAIL'] as const,
        dedupe: base('workspace_reactivated'),
        relatedType: 'tenant',
        relatedId: ctx.tenantId,
      }));
    }
    case 'support_access.requested': {
      const grantId = field(data, 'grant_id');
      const admins = await clientAdminIds(db, ctx);
      return admins.map((userId) => ({
        userId,
        template: 'support_access_requested' as const,
        channels: ['IN_APP', 'EMAIL'] as const,
        dedupe: base('support_access_requested'),
        ...(isUuid(grantId) ? { relatedType: 'support_access_grant', relatedId: grantId } : {}),
      }));
    }
    case 'support_access.approved': {
      const grantId = field(data, 'grant_id');
      if (!isUuid(grantId)) return [];
      const grant = await db.supportAccessGrant.findFirst({
        where: { id: grantId, tenantId: ctx.tenantId },
        select: { staffUserId: true },
      });
      // The requesting staff member hears about it by email only; they have no inbox in the tenant.
      return grant
        ? [
            {
              userId: grant.staffUserId,
              template: 'support_access_approved',
              channels: ['EMAIL'],
              dedupe: base('support_access_approved'),
              relatedType: 'support_access_grant',
              relatedId: grantId,
            },
          ]
        : [];
    }
    default:
      return [];
  }
}

const CASE_EVENTS = new Set(['privacy_request.status_changed', 'grievance.status_changed']);

/** QUEUED emails to a Data Principal (no user) about the case this event is for. */
async function pendingExternalEmails(
  db: TenantDb,
  ctx: TenantContext,
  event: StoredEvent,
): Promise<string[]> {
  if (!CASE_EVENTS.has(event.eventType)) return [];
  const caseId = field(field(event.payload, 'data'), 'case_id');
  if (!isUuid(caseId)) return [];
  const rows = await db.notification.findMany({
    where: {
      tenantId: ctx.tenantId,
      channel: 'EMAIL',
      status: 'QUEUED',
      recipientUserId: null,
      recipientAddressEnc: { not: null },
      relatedId: caseId,
    },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

/** Test seams: the evidence port and the clock the state-changing handlers use. */
export interface EventDeps {
  evidence?: EvidencePort;
  now?: () => Date;
}

export interface EventOutcome {
  created: number;
  deliveriesQueued: number;
  /** Report jobs added to the `reports` queue (event `report.requested`). */
  reportsQueued?: number;
  /** Webhook deliveries queued for this event (M32). */
  webhooksQueued?: number;
  /** Controls moved out of VERIFIED (event `evidence.invalidated`). */
  controlsMoved?: number;
  /** The erasure task a D2 erasure approval produced (event `privacy_request.erasure_approved`). */
  erasure?: ErasureHandoffOutcome;
}

/**
 * Handlers that change state instead of (or as well as) notifying. Each runs in the event's tenant
 * transaction and is idempotent.
 */
async function applyEvent(
  db: TenantDb,
  ctx: TenantContext,
  event: StoredEvent,
  deps: EventDeps,
): Promise<{ reportId?: string; controlsMoved?: number; erasure?: ErasureHandoffOutcome }> {
  const data = field(event.payload, 'data');
  switch (event.eventType) {
    case 'report.requested': {
      const reportId = field(data, 'report_id');
      return isUuid(reportId) ? { reportId } : {};
    }
    case 'evidence.invalidated': {
      const evidenceId = field(data, 'evidence_id');
      const reason = field(data, 'reason');
      const controlIds = field(data, 'control_ids');
      if (
        !isUuid(evidenceId) ||
        (reason !== 'EXPIRED' && reason !== 'REJECTED') ||
        !Array.isArray(controlIds)
      ) {
        throw new PermanentJobError('invalid_event');
      }
      const outcome = await applyEvidenceInvalidation(
        db,
        jobScope(ctx, (deps.now ?? (() => new Date()))(), deps.evidence),
        {
          eventId: event.id,
          evidenceId,
          reason,
          controlIds: controlIds.filter((id): id is string => isUuid(id)),
        },
      );
      return { controlsMoved: outcome.moved };
    }
    case 'privacy_request.erasure_approved':
      return {
        erasure: await applyErasureApproved(db, ctx, event, (deps.now ?? (() => new Date()))()),
      };
    default:
      return {};
  }
}

export async function processEvent(
  job: Pick<Job<EventJobData>, 'data' | 'id' | 'attemptsMade' | 'opts'>,
  env: WorkerEnv,
  queues: Queues,
  deps: EventDeps = {},
): Promise<EventOutcome> {
  const payload = {
    tenantId: job.data.tenantId,
    requestId: job.data.requestId,
    triggeredBy: job.data.triggeredBy,
  };
  const jobId = String(job.id ?? job.data.outboxEventId);
  const summary = { outboxEventId: job.data.outboxEventId, eventType: job.data.eventType };
  const attempts = job.attemptsMade + 1;
  const last = attempts >= (job.opts.attempts ?? 1);
  try {
    await recordJobRun(payload, {
      queue: QUEUES.events,
      jobName: 'outbox-event',
      jobId,
      status: 'RUNNING',
      attempts,
      summary,
    });
    const result = await withTenantJob(payload, async (db, ctx) => {
      const event = await db.outboxEvent.findFirst({
        where: { id: job.data.outboxEventId, tenantId: ctx.tenantId },
        select: { id: true, eventType: true, payload: true },
      });
      if (!event) throw new PermanentJobError('event_not_found');
      const applied = await applyEvent(db, ctx, event, deps);
      const specs = await specsFor(db, ctx, event);
      const result = await createNotifications(db, ctx, specs);
      // A response to a Data Principal was queued by the request in the same transaction as this event
      // (it has no user to put in a spec). Find it by the case id so it is delivered exactly once.
      const external = await pendingExternalEmails(db, ctx, event);
      // Customer webhooks (M32): one first-attempt row per matching endpoint, in this transaction.
      const webhooks = await planWebhookDeliveries(db, ctx, event);
      return {
        webhooks,
        ...result,
        pendingEmailIds: [...new Set([...result.pendingEmailIds, ...external])],
        ...applied,
      };
    });
    // After the commit. If this fails, the job is retried: the rows exist, still QUEUED, so they are
    // found again here and queued; BullMQ ignores a second add with the same job id.
    for (const id of result.pendingEmailIds) {
      await queues.delivery.add(
        'send-email',
        { ...payload, notificationId: id },
        deliveryJobOptions(env, id),
      );
    }
    // Also after the commit: the report job is added once the request's row is certain to exist. A retry
    // adds the same job id again, which BullMQ ignores.
    if (result.reportId) {
      await queues.reports.add(
        'generate-report',
        { ...payload, reportId: result.reportId },
        reportJobOptions(env, result.reportId),
      );
    }
    // And the webhook attempts: the rows exist, so a retry of this job adds the same job ids again.
    await enqueueWebhookJobs(env, queues, payload, result.webhooks);
    await recordJobRun(payload, {
      queue: QUEUES.events,
      jobName: 'outbox-event',
      jobId,
      status: 'SUCCEEDED',
      attempts,
      summary: { ...summary, created: result.created },
    });
    return {
      created: result.created,
      deliveriesQueued: result.pendingEmailIds.length,
      ...(result.reportId ? { reportsQueued: 1 } : {}),
      ...(result.webhooks.length ? { webhooksQueued: result.webhooks.length } : {}),
      ...(result.controlsMoved !== undefined ? { controlsMoved: result.controlsMoved } : {}),
      ...(result.erasure ? { erasure: result.erasure } : {}),
    };
  } catch (err) {
    const safe = toSafeError(err);
    const permanent = safe instanceof PermanentJobError;
    await recordJobRun(payload, {
      queue: QUEUES.events,
      jobName: 'outbox-event',
      jobId,
      status: permanent || last ? 'FAILED' : 'QUEUED',
      attempts,
      summary,
      error: safe.code,
    }).catch(() => undefined);
    throw safe;
  }
}
