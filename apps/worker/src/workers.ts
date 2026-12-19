import type { Mailer } from '@dpdp/auth';
import { Worker, type ConnectionOptions } from 'bullmq';
import { deliverNotification } from './delivery.js';
import type { WorkerEnv } from './env.js';
import { errorCode } from './errors.js';
import { processEvent } from './events.js';
import { processFileScanJob, runFileScanSweep, type FileScanDeps } from './files/scan-job.js';
import { log } from './log.js';
import { QUEUES, type FileScanJobData, type Queues } from './queues.js';
import { processReportJob, type ReportDeps } from './reports.js';
import { deliverWebhook, type WebhookDeps } from './webhooks.js';
import { runCaseDeadlineScan, CASE_DEADLINE_JOB } from './case-deadlines.js';
import { runReminderScan } from './reminders.js';

export interface WorkerExtras {
  /** Present when object storage is configured: starts the `reports` worker. */
  reports?: ReportDeps;
  /** Present when FILE_SCANNER is not `off`: starts the `files` worker. */
  files?: FileScanDeps;
  /** Transport, DNS and clock for webhook delivery; the defaults are the real ones. */
  webhooks?: WebhookDeps;
}

/** The BullMQ workers: events, email delivery, reminders and, when configured, reports and file scans. */
export function startWorkers(
  env: WorkerEnv,
  connection: ConnectionOptions,
  queues: Queues,
  mailer: Mailer,
  { reports, files, webhooks }: WorkerExtras = {},
): Worker[] {
  const opts = { connection, prefix: env.WORKER_QUEUE_PREFIX, concurrency: env.WORKER_CONCURRENCY };
  const workers = [
    new Worker(QUEUES.events, (job) => processEvent(job, env, queues), opts),
    new Worker(QUEUES.delivery, (job) => deliverNotification(job, env, mailer), opts),
    new Worker(QUEUES.webhooks, (job) => deliverWebhook(job, env, queues, webhooks), opts),
    // One queue, two repeatable jobs: the daily reminder scan and the hourly case-deadline scan.
    new Worker(
      QUEUES.reminders,
      (job) =>
        job.name === CASE_DEADLINE_JOB.name
          ? runCaseDeadlineScan(env, queues)
          : runReminderScan(env, queues),
      { ...opts, concurrency: 1 },
    ),
  ];
  if (reports) {
    // A few at a time: each PDF holds a browser page.
    workers.push(
      new Worker(QUEUES.reports, (job) => processReportJob(job, reports), {
        ...opts,
        concurrency: Math.min(opts.concurrency, 2),
      }),
    );
  }
  if (files) {
    workers.push(
      new Worker(
        QUEUES.files,
        (job) =>
          job.name === 'sweep' ? runFileScanSweep(env, queues) : processFileScanJob(job, files),
        opts,
      ),
    );
  }
  for (const w of workers) {
    w.on('failed', (job, err) =>
      log('warn', 'job_failed', {
        queue: w.name,
        jobId: job?.id,
        request_id: (job?.data as { requestId?: string | null } | undefined)?.requestId ?? null,
        attempt: job?.attemptsMade,
        code: errorCode(err),
      }),
    );
    w.on('error', () => log('error', 'worker_error', { queue: w.name, code: 'redis_error' }));
  }
  return workers;
}

/** The repeatable sweep that finds uploads still waiting for a scan. */
export async function scheduleFileScanSweep(env: WorkerEnv, queues: Queues): Promise<void> {
  await queues.files.upsertJobScheduler(
    'file-scan-sweep',
    { every: env.FILE_SCAN_INTERVAL_MS },
    {
      name: 'sweep',
      // The sweep carries no payload; the cast only satisfies the queue's per-file job type.
      data: {} as FileScanJobData,
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );
}
