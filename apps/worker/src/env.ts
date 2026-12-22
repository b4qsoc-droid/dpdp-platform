import { z } from 'zod';

const bool = z
  .enum(['true', 'false'])
  .transform((v) => v === 'true')
  .or(z.boolean());

const schema = z.object({
  REDIS_URL: z.string().min(1),
  /** Every link in an email or notification is built on this origin and nothing else. */
  APP_BASE_URL: z.url(),
  SMTP_HOST: z.string().min(1),
  SMTP_PORT: z.coerce.number().int().min(1),
  SMTP_SECURE: bool.default(false),
  SMTP_FROM: z.string().min(3),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),

  /** Redis key prefix for every queue (tests use their own). */
  WORKER_QUEUE_PREFIX: z.string().min(1).default('dpdp'),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(5),

  RELAY_BATCH_SIZE: z.coerce.number().int().min(1).max(500).default(100),
  RELAY_POLL_MS: z.coerce.number().int().min(50).default(1000),
  /** Failed publishes before an event is dead-lettered. */
  RELAY_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(50).default(8),
  RELAY_BASE_DELAY_MS: z.coerce.number().int().min(1).default(1000),
  RELAY_MAX_DELAY_MS: z.coerce.number().int().min(1).default(300_000),

  /** BullMQ attempts (with exponential backoff) for the event consumer and the email delivery. */
  CONSUMER_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
  CONSUMER_BACKOFF_MS: z.coerce.number().int().min(1).default(2000),
  DELIVERY_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
  DELIVERY_BACKOFF_MS: z.coerce.number().int().min(1).default(5000),

  /**
   * Object storage for generated reports and uploaded files. Optional here so the notification-only
   * tests need none; the reports and files workers refuse to start without it (see storage.ts).
   */
  S3_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().optional(),
  S3_FORCE_PATH_STYLE: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_BUCKET_EVIDENCE: z.string().optional(),
  S3_BUCKET_QUARANTINE: z.string().optional(),
  S3_BUCKET_REPORTS: z.string().optional(),
  S3_SIGNED_URL_TTL_SECONDS: z.string().optional(),

  /**
   * Malware scanning of uploads. `off` (default): the files queue is not started and every upload stays
   * PENDING, which means it can be neither approved nor downloaded. `clamav`: scan with clamd. NODE_ENV=production
   * refuses `off`: real ClamAV is required before live data.
   */
  FILE_SCANNER: z.enum(['off', 'clamav']).default('off'),
  CLAMAV_HOST: z.string().min(1).default('localhost'),
  CLAMAV_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
  /** Sweep for new uploads every this many ms. */
  FILE_SCAN_INTERVAL_MS: z.coerce.number().int().min(100).default(30_000),
  FILE_SCAN_BATCH_SIZE: z.coerce.number().int().min(1).max(500).default(50),
  /** clamd refuses streams above its StreamMaxLength (default 25 MB); uploads are capped at 25 MB. */
  FILE_SCAN_TIMEOUT_MS: z.coerce.number().int().min(1000).default(120_000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  /** Webhook delivery (M32). Attempts per delivery series, counting the first. */
  WEBHOOK_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(8),
  /** First retry gap; later gaps are fixed multiples of it (webhooks.ts), about 22 h 40 min in all. */
  WEBHOOK_BACKOFF_BASE_MS: z.coerce.number().int().min(1).default(30_000),
  WEBHOOK_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(10_000),
  /** Deliveries that end FAILED or DEAD_LETTERED in a row before the endpoint is disabled. */
  WEBHOOK_DISABLE_AFTER: z.coerce.number().int().min(1).default(50),

  /** Port of the /health and /ready listener (0 turns it off). */
  WORKER_HEALTH_PORT: z.coerce.number().int().min(0).max(65535).default(8081),

  /** Daily reminder scan, UTC (default 06:00 UTC). */
  REMINDER_CRON: z.string().min(9).default('0 6 * * *'),
  /** Hourly scan of grievance and rights-request deadlines (reminders and escalation), UTC. */
  CASE_DEADLINE_CRON: z.string().min(9).default('0 * * * *'),
  /** Origin of the public privacy centre. Links to Data Principals use it; defaults to APP_BASE_URL. */
  PUBLIC_BASE_URL: z.url().optional(),
  /** Hourly scan for time-critical governance deadlines (breach report 24 h and 6 h left), UTC. */
  GOVERNANCE_DEADLINE_CRON: z.string().min(9).default('5 * * * *'),
  /** Nightly governance jobs (evidence expiry, retention review, vendor review), UTC (default 01:30). */
  GOVERNANCE_CRON: z.string().min(9).default('30 1 * * *'),
  /** BullMQ attempts (with exponential backoff) for each per-tenant governance job. */
  GOVERNANCE_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(4),
  GOVERNANCE_BACKOFF_MS: z.coerce.number().int().min(1).default(30_000),
});

export type WorkerEnv = z.infer<typeof schema>;

export function loadWorkerEnv(source: Record<string, string | undefined> = process.env): WorkerEnv {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    // Names only: never print values (they can be secrets).
    const names = [...new Set(parsed.error.issues.map((i) => i.path.join('.')))];
    throw new Error(`Invalid worker environment: ${names.join(', ')}`);
  }
  return parsed.data;
}
