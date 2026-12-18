import type { Mailer } from '@dpdp/auth';
import { Worker, type ConnectionOptions } from 'bullmq';
import { deliverNotification } from './delivery.js';
import type { WorkerEnv } from './env.js';
import { errorCode } from './errors.js';
import { processEvent } from './events.js';
import { log } from './log.js';
import { QUEUES, type Queues } from './queues.js';
import { runCaseDeadlineScan, CASE_DEADLINE_JOB } from './case-deadlines.js';
import { runReminderScan } from './reminders.js';

/** The three BullMQ workers: event consumer, email delivery, reminder scan. */
export function startWorkers(
  env: WorkerEnv,
  connection: ConnectionOptions,
  queues: Queues,
  mailer: Mailer,
): Worker[] {
  const opts = { connection, prefix: env.WORKER_QUEUE_PREFIX, concurrency: env.WORKER_CONCURRENCY };
  const workers = [
    new Worker(QUEUES.events, (job) => processEvent(job, env, queues), opts),
    new Worker(QUEUES.delivery, (job) => deliverNotification(job, env, mailer), opts),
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
  for (const w of workers) {
    w.on('failed', (job, err) =>
      log('warn', 'job_failed', {
        queue: w.name,
        jobId: job?.id,
        attempt: job?.attemptsMade,
        code: errorCode(err),
      }),
    );
    w.on('error', () => log('error', 'worker_error', { queue: w.name, code: 'redis_error' }));
  }
  return workers;
}
