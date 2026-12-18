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

  /** Daily reminder scan, UTC (default 06:00 UTC). */
  REMINDER_CRON: z.string().min(9).default('0 6 * * *'),
  /** Hourly scan of grievance and rights-request deadlines (reminders and escalation), UTC. */
  CASE_DEADLINE_CRON: z.string().min(9).default('0 * * * *'),
  /** Origin of the public privacy centre. Links to Data Principals use it; defaults to APP_BASE_URL. */
  PUBLIC_BASE_URL: z.url().optional(),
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
