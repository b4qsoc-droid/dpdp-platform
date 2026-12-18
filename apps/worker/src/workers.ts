import type { Mailer } from '@dpdp/auth';
import { Worker, type ConnectionOptions, type Job } from 'bullmq';
import { deliverNotification } from './delivery.js';
import type { WorkerEnv } from './env.js';
import { JobError, errorCode } from './errors.js';
import { processEvent } from './events.js';
import {
  GOVERNANCE_NIGHTLY,
  fanOutGovernanceJobs,
  processGovernanceJob,
} from './governance-jobs.js';
import {
  DEADLINE_KINDS,
  GOVERNANCE_DEADLINE_JOB,
  runGovernanceReminders,
} from './governance-reminders.js';
import { log } from './log.js';
import { QUEUES, type Queues } from './queues.js';
import { runReminderScan } from './reminders.js';

/**
 * The daily reminder job: D1's scan (trials, support requests) and the D3 governance kinds. Both run
 * even if one fails; the failure is reported as a short code.
 */
async function runDailyReminders(env: WorkerEnv, queues: Queues): Promise<unknown> {
  const [platform, governance] = await Promise.allSettled([
    runReminderScan(env, queues),
    runGovernanceReminders(env, queues),
  ]);
  for (const r of [platform, governance]) {
    if (r.status === 'rejected') throw new JobError(errorCode(r.reason));
  }
  return { platform: (platform as PromiseFulfilledResult<unknown>).value, governance };
}

/** The reminders queue carries the daily scan and the hourly governance deadline scan. */
function processReminderJob(job: { name: string }, env: WorkerEnv, queues: Queues) {
  return job.name === GOVERNANCE_DEADLINE_JOB.name
    ? runGovernanceReminders(env, queues, { kinds: DEADLINE_KINDS })
    : runDailyReminders(env, queues);
}

/** The governance queue carries the nightly fan-out and the per-tenant jobs it adds. */
function processGovernance(job: Job, env: WorkerEnv, queues: Queues) {
  return job.name === GOVERNANCE_NIGHTLY.name
    ? fanOutGovernanceJobs(env, queues)
    : processGovernanceJob(job);
}

/** The four BullMQ workers: event consumer, email delivery, reminder scans, governance jobs. */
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
    new Worker(QUEUES.reminders, (job) => processReminderJob(job, env, queues), {
      ...opts,
      concurrency: 1,
    }),
    new Worker(QUEUES.governance, (job) => processGovernance(job, env, queues), opts),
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
