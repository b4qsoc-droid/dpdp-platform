/**
 * Worker process: outbox relay + event consumer + email delivery + reminders + nightly governance jobs.
 *   pnpm worker:start
 * Needs Postgres (DATABASE_URL, role dpdp_app), Redis (REDIS_URL) and SMTP (Mailpit locally).
 */
import { SmtpMailer } from '@dpdp/auth';
import { disconnectDatabase } from '@dpdp/database';
import { config } from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { redisConnection } from './connection.js';
import { loadWorkerEnv } from './env.js';
import { scheduleGovernanceJobs } from './governance-jobs.js';
import { scheduleGovernanceDeadlineScan } from './governance-reminders.js';
import { log } from './log.js';
import { createQueues } from './queues.js';
import { scheduleReminders } from './reminders.js';
import { bullPublisher, startRelay } from './relay.js';
import { startWorkers } from './workers.js';

config({
  path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../.env'),
  quiet: true,
});

const env = loadWorkerEnv();
const connection = redisConnection(env.REDIS_URL);
const queues = createQueues(env, connection);
const mailer = new SmtpMailer(env);
const workers = startWorkers(env, connection, queues, mailer);

await scheduleReminders(env, queues);
await scheduleGovernanceDeadlineScan(env, queues);
await scheduleGovernanceJobs(env, queues);
const relay = startRelay(env, bullPublisher(env, queues));
log('info', 'worker_started', { queues: workers.map((w) => w.name).join(',') });

let closing = false;
async function shutdown(signal: string): Promise<void> {
  if (closing) return;
  closing = true;
  log('info', 'worker_stopping', { signal });
  await relay.stop();
  await Promise.all(workers.map((w) => w.close()));
  await queues.close();
  mailer.close();
  await disconnectDatabase();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
