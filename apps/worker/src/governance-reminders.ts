/**
 * D3 governance reminders, found with app_governance_reminder_candidates() (ids, kind and date only):
 *
 *   breach_initial_notice        the immediate breach-notice task is still open
 *   breach_report_due_24h/_6h    the detailed breach report task has about 24 h / 6 h left
 *   retention_review_due         a retention review task is open and due
 *   vendor_review_due            a vendor review task is open and due
 *   finding_remediation_overdue  an OPEN or REMEDIATION finding is past its due date
 *
 * Recipients are the active CLIENT_ADMINs and PRIVACY_OFFICERs. Notifications are category + link
 * (templates.ts): never an incident, vendor, rule or finding name. Dedupe keys make a repeated scan a
 * no-op: the two breach-report stages fire once per incident and stage (not once a day), the other
 * kinds once per item per UTC day.
 *
 * Two entry points share the code: the daily scan (all kinds, run with D1's reminder scan) and an
 * hourly deadline scan (breach-report stages only), because 24 h and 6 h left cannot be seen once a day.
 */
import {
  listGovernanceReminderCandidates,
  systemJobPayload,
  withTenantJob,
  TenantJobError,
  type GovernanceReminderCandidate,
  type GovernanceReminderKind,
} from '@dpdp/database';
import type { WorkerEnv } from './env.js';
import { log } from './log.js';
import { createNotifications, governanceRecipientIds } from './notify.js';
import { QUEUES, deliveryJobOptions, type Queues } from './queues.js';
import type { TemplateKey } from './templates.js';

const TEMPLATE_BY_KIND = {
  breach_initial_notice: 'breach_initial_notice',
  breach_report_due_24h: 'breach_report_due_24h',
  breach_report_due_6h: 'breach_report_due_6h',
  retention_review_due: 'retention_review_due',
  vendor_review_due: 'vendor_review_due',
  finding_remediation_overdue: 'finding_remediation_overdue',
} as const satisfies Record<GovernanceReminderKind, TemplateKey>;

const RELATED_TYPE: Record<GovernanceReminderKind, string> = {
  breach_initial_notice: 'incident',
  breach_report_due_24h: 'incident',
  breach_report_due_6h: 'incident',
  retention_review_due: 'retention_rule',
  vendor_review_due: 'vendor',
  finding_remediation_overdue: 'finding',
};

/** The only kinds the hourly scan handles. */
export const DEADLINE_KINDS: readonly GovernanceReminderKind[] = [
  'breach_report_due_24h',
  'breach_report_due_6h',
];

const STAGED: ReadonlySet<GovernanceReminderKind> = new Set(DEADLINE_KINDS);

export interface GovernanceReminderOutcome {
  candidates: number;
  created: number;
  deliveriesQueued: number;
}

export async function runGovernanceReminders(
  env: WorkerEnv,
  queues: Pick<Queues, 'delivery'>,
  options: { kinds?: readonly GovernanceReminderKind[]; now?: Date } = {},
): Promise<GovernanceReminderOutcome> {
  const now = options.now ?? new Date();
  const day = now.toISOString().slice(0, 10);
  const wanted = options.kinds ? new Set(options.kinds) : null;
  const all = await listGovernanceReminderCandidates(now);
  const candidates = wanted ? all.filter((c) => wanted.has(c.kind)) : all;
  const outcome: GovernanceReminderOutcome = {
    candidates: candidates.length,
    created: 0,
    deliveriesQueued: 0,
  };
  for (const c of candidates) {
    try {
      await notify(env, queues, c, day, now, outcome);
    } catch (err) {
      if (err instanceof TenantJobError && err.code === 'tenant_closed') continue;
      // One tenant failing must not stop the others; the next scan picks it up.
      log('error', 'governance_reminder_failed', {
        tenantId: c.tenantId,
        kind: c.kind,
        code: err instanceof TenantJobError ? err.code : 'internal_error',
      });
    }
  }
  return outcome;
}

async function notify(
  env: WorkerEnv,
  queues: Pick<Queues, 'delivery'>,
  c: GovernanceReminderCandidate,
  day: string,
  now: Date,
  outcome: GovernanceReminderOutcome,
): Promise<void> {
  const payload = systemJobPayload(c.tenantId);
  const template = TEMPLATE_BY_KIND[c.kind];
  const dedupe = STAGED.has(c.kind)
    ? `rem:${c.kind}:${c.itemId}`
    : `rem:${c.kind}:${c.itemId}:${day}`;
  const result = await withTenantJob(payload, async (db, ctx) => {
    const recipients = await governanceRecipientIds(db, ctx);
    return createNotifications(
      db,
      ctx,
      recipients.map((userId) => ({
        userId,
        template,
        channels: ['IN_APP', 'EMAIL'] as const,
        dedupe,
        relatedType: RELATED_TYPE[c.kind],
        relatedId: c.itemId,
      })),
      now,
    );
  });
  outcome.created += result.created;
  for (const id of result.pendingEmailIds) {
    await queues.delivery.add(
      'send-email',
      { ...payload, notificationId: id },
      deliveryJobOptions(env, id),
    );
    outcome.deliveriesQueued += 1;
  }
}

export const GOVERNANCE_DEADLINE_JOB = {
  queue: QUEUES.reminders,
  name: 'governance-deadline-scan',
  scheduler: 'hourly-governance-deadline-scan',
} as const;

export async function scheduleGovernanceDeadlineScan(
  env: WorkerEnv,
  queues: Pick<Queues, 'reminders'>,
): Promise<void> {
  await queues.reminders.upsertJobScheduler(
    GOVERNANCE_DEADLINE_JOB.scheduler,
    { pattern: env.GOVERNANCE_DEADLINE_CRON, tz: 'UTC' },
    {
      name: GOVERNANCE_DEADLINE_JOB.name,
      data: {},
      opts: { attempts: 3, backoff: { type: 'exponential', delay: 60_000 }, removeOnComplete: 30 },
    },
  );
}
