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
  /** One job per report, id = report id (M34). */
  reports: 'reports',
  /** Malware scanning of uploads: the sweep and one job per file. */
  files: 'files',
} as const;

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

export interface Queues {
  events: Queue<EventJobData>;
  delivery: Queue<DeliveryJobData>;
  reminders: Queue;
  reports: Queue<ReportJobData>;
  files: Queue<FileScanJobData>;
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

export function reportJobOptions(env: WorkerEnv, reportId: string): JobsOptions {
  return {
    jobId: reportId,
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
  const reports = new Queue<ReportJobData>(QUEUES.reports, opts);
  const files = new Queue<FileScanJobData>(QUEUES.files, opts);
  return {
    events,
    delivery,
    reminders,
    reports,
    files,
    close: async () => {
      await Promise.all([
        events.close(),
        delivery.close(),
        reminders.close(),
        reports.close(),
        files.close(),
      ]);
    },
  };
}
