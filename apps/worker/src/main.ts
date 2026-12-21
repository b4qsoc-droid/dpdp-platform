/**
 * Worker process: outbox relay + event consumer + email delivery + reminders + nightly governance jobs.
 *   pnpm worker:start
 * Needs Postgres (DATABASE_URL, role dpdp_app), Redis (REDIS_URL) and SMTP (Mailpit locally).
 */
import { SmtpMailer } from '@dpdp/auth';
import { governanceScanRecorder } from './files/recorder.js';
import { ClamAvScanner } from './files/clamav.js';
import { createChromiumPdfRenderer } from './pdf.js';
import { storageFromEnv } from './storage.js';
import { disconnectDatabase, pingDatabase } from '@dpdp/database';
import { config } from 'dotenv';
import { Redis } from 'ioredis';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { redisConnection } from './connection.js';
import { loadWorkerEnv } from './env.js';
import { scheduleGovernanceJobs } from './governance-jobs.js';
import { scheduleGovernanceDeadlineScan } from './governance-reminders.js';
import { startHealthServer } from './health.js';
import { log } from './log.js';
import { createQueues } from './queues.js';
import { scheduleCaseDeadlines } from './case-deadlines.js';
import { scheduleReminders } from './reminders.js';
import { bullPublisher, startRelay } from './relay.js';
import { scheduleFileScanSweep, startWorkers, type WorkerExtras } from './workers.js';

config({
  path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../.env'),
  quiet: true,
});

const env = loadWorkerEnv();
const connection = redisConnection(env.REDIS_URL);
const queues = createQueues(env, connection);
const mailer = new SmtpMailer(env);
if (env.NODE_ENV === 'production' && env.FILE_SCANNER === 'off') {
  throw new Error(
    'FILE_SCANNER=off is not allowed in production: real ClamAV is required before live data',
  );
}
const collaborators: WorkerExtras = {};
let pingObjectStore: (() => Promise<void>) | undefined;
const pdf = createChromiumPdfRenderer({ executablePath: process.env.PDF_CHROMIUM_PATH });
if (env.S3_ENDPOINT || env.S3_BUCKET_REPORTS) {
  const storage = storageFromEnv(env);
  pingObjectStore = () => storage.ping();
  collaborators.reports = { storage, pdf };
  if (env.FILE_SCANNER === 'clamav') {
    collaborators.files = {
      storage,
      scanner: new ClamAvScanner(env.CLAMAV_HOST, env.CLAMAV_PORT, env.FILE_SCAN_TIMEOUT_MS),
      recorder: governanceScanRecorder,
    };
  }
} else {
  log('warn', 'object_storage_not_configured', { reports: 'disabled', files: 'disabled' });
}
if (env.FILE_SCANNER === 'off') {
  log('warn', 'file_scanning_disabled', {
    effect: 'uploads stay PENDING: they cannot be approved or downloaded',
  });
}
const workers = startWorkers(env, connection, queues, mailer, collaborators);
if (collaborators.files) await scheduleFileScanSweep(env, queues);

await scheduleReminders(env, queues);
await scheduleCaseDeadlines(env, queues);
await scheduleGovernanceDeadlineScan(env, queues);
await scheduleGovernanceJobs(env, queues);
const relay = startRelay(env, bullPublisher(env, queues));
// A separate small client for the readiness probe, so a probe never queues behind BullMQ's blocking commands.
const probeRedis =
  env.WORKER_HEALTH_PORT > 0
    ? new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1, enableOfflineQueue: false })
    : null;
const health =
  env.WORKER_HEALTH_PORT > 0
    ? await startHealthServer({
        port: env.WORKER_HEALTH_PORT,
        probes: {
          database: () => pingDatabase(),
          redis: () => probeRedis!.ping(),
          ...(pingObjectStore ? { object_store: pingObjectStore } : {}),
        },
      })
    : null;
log('info', 'worker_started', {
  queues: workers.map((w) => w.name).join(','),
  health_port: health?.port ?? 0,
});

let closing = false;
async function shutdown(signal: string): Promise<void> {
  if (closing) return;
  closing = true;
  log('info', 'worker_stopping', { signal });
  await health?.close();
  probeRedis?.disconnect();
  await relay.stop();
  await Promise.all(workers.map((w) => w.close()));
  await queues.close();
  await pdf.close();
  mailer.close();
  await disconnectDatabase();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
