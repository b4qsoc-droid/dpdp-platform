import { Queue, type ConnectionOptions, type JobsOptions } from 'bullmq';
import type { TenantJobPayload } from '@dpdp/database';
import type { WorkerEnv } from './env.js';

export const QUEUES = {
  /** One job per outbox event, id = event id. */
  events: 'outbox-events',
  /** One job per email notification, id = notification id. */
  delivery: 'notification-delivery',
  /** The daily reminder scan (repeatable). */
  reminders: 'reminders',
  /** Nightly D3 governance jobs: one fan-out job, then one job per tenant and kind. */
  governance: 'governance',
  /** One job per report, id = report id (M34). */
  reports: 'reports',
  /** Malware scanning of uploads: the sweep and one job per file. */
  files: 'files',
  /** One job per webhook delivery attempt (M32). */
  webhooks: 'webhook-delivery',
} as const;

/** The per-tenant governance jobs (job name = kind). Each calls one entry point in @dpdp/governance. */
export const GOVERNANCE_JOB_KINDS = [
  'evidence-expiry',
  'retention-review',
  'vendor-review',
] as const;
export type GovernanceJobKind = (typeof GOVERNANCE_JOB_KINDS)[number];

/** Per-tenant governance job payload: tenant id and trace ids only. */
export type GovernanceJobData = TenantJobPayload;

/** The only fields a tenant job carries: ids and the event type. Never an address or a name. */
export interface EventJobData extends TenantJobPayload {
  outboxEventId: string;
  eventType: string;
}

export interface DeliveryJobData extends TenantJobPayload {
  notificationId: string;
}

export interface ReportJobData extends TenantJobPayload {
  reportId: string;
}

export interface FileScanJobData extends TenantJobPayload {
  fileObjectId: string;
}

/** One webhook attempt. The row in webhook_deliveries is (endpoint, event, attempt). */
export interface WebhookJobData extends TenantJobPayload {
  endpointId: string;
  outboxEventId: string;
  attempt: number;
  /** First attempt number of this series (a redelivery starts a new series). */
  seriesStart: number;
}

export interface Queues {
  events: Queue<EventJobData>;
  delivery: Queue<DeliveryJobData>;
  reminders: Queue;
  governance: Queue;
  reports: Queue<ReportJobData>;
  files: Queue<FileScanJobData>;
  webhooks: Queue<WebhookJobData>;
  close(): Promise<void>;
}

const KEEP_COMPLETED = { age: 7 * 24 * 3600 } as const;

export function eventJobOptions(env: WorkerEnv, eventId: string): JobsOptions {
  return {
    // The event id is the job id: adding the same event twice creates one job.
    jobId: eventId,
    attempts: env.CONSUMER_ATTEMPTS,
    backoff: { type: 'exponential', delay: env.CONSUMER_BACKOFF_MS },
    removeOnComplete: KEEP_COMPLETED,
    // Failed jobs stay: after the last attempt they are the dead-letter list.
    removeOnFail: false,
  };
}

export function deliveryJobOptions(env: WorkerEnv, notificationId: string): JobsOptions {
  return {
    jobId: notificationId,
    attempts: env.DELIVERY_ATTEMPTS,
    backoff: { type: 'exponential', delay: env.DELIVERY_BACKOFF_MS },
    removeOnComplete: KEEP_COMPLETED,
    removeOnFail: false,
  };
}

export function governanceJobOptions(
  env: WorkerEnv,
  kind: GovernanceJobKind,
  tenantId: string,
  day: string,
): JobsOptions {
  return {
    // One job per kind, tenant and UTC day: a second fan-out the same day adds nothing. (BullMQ ids
    // cannot contain ':'.)
    jobId: `${kind}-${tenantId}-${day}`,
    attempts: env.GOVERNANCE_ATTEMPTS,
    backoff: { type: 'exponential', delay: env.GOVERNANCE_BACKOFF_MS },
    removeOnComplete: KEEP_COMPLETED,
    removeOnFail: false,
  };
}

export function reportJobOptions(env: WorkerEnv, reportId: string): JobsOptions {
  return {
    jobId: reportId,
    attempts: env.CONSUMER_ATTEMPTS,
    backoff: { type: 'exponential', delay: env.CONSUMER_BACKOFF_MS },
    removeOnComplete: KEEP_COMPLETED,
    removeOnFail: false,
  };
}

/** Retries of a webhook are scheduled by the delivery itself (delayed jobs); BullMQ retries only crashes. */
export function webhookJobOptions(env: WorkerEnv, jobId: string, delay = 0): JobsOptions {
  return {
    jobId,
    delay,
    attempts: env.CONSUMER_ATTEMPTS,
    backoff: { type: 'exponential', delay: env.CONSUMER_BACKOFF_MS },
    removeOnComplete: KEEP_COMPLETED,
    removeOnFail: false,
  };
}

export function createQueues(env: WorkerEnv, connection: ConnectionOptions): Queues {
  const opts = { connection, prefix: env.WORKER_QUEUE_PREFIX };
  const events = new Queue<EventJobData>(QUEUES.events, opts);
  const delivery = new Queue<DeliveryJobData>(QUEUES.delivery, opts);
  const reminders = new Queue(QUEUES.reminders, opts);
  const governance = new Queue(QUEUES.governance, opts);
  const reports = new Queue<ReportJobData>(QUEUES.reports, opts);
  const files = new Queue<FileScanJobData>(QUEUES.files, opts);
  const webhooks = new Queue<WebhookJobData>(QUEUES.webhooks, opts);
  return {
    events,
    delivery,
    reminders,
    governance,
    reports,
    files,
    webhooks,
    close: async () => {
      await Promise.all([
        events.close(),
        delivery.close(),
        reminders.close(),
        governance.close(),
        reports.close(),
        files.close(),
        webhooks.close(),
      ]);
    },
  };
}
