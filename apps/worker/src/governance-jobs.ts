/**
 * Nightly D3 governance jobs. Repeatable BullMQ job `governance-nightly` (UTC, GOVERNANCE_CRON) lists
 * the active tenants and adds one job per tenant and kind to the same queue:
 *
 *   evidence-expiry   -> runEvidenceExpiryJob   (accepted evidence past its expiry is invalidated)
 *   retention-review  -> runRetentionReviewJob  (review tasks for rules whose review is due)
 *   vendor-review     -> runVendorReviewJob     (review tasks for vendors whose review is due)
 *
 * Each per-tenant job runs under withTenantJob, so one tenant's failure is retried on its own and
 * never stops another tenant. Job ids carry the day, so a repeated fan-out adds nothing. Payloads and
 * job_runs hold ids and counts only.
 */
import { runEvidenceExpiryJob, runRetentionReviewJob, runVendorReviewJob } from '@dpdp/governance';
import { listActiveTenantIds, systemJobPayload, type TenantJobPayload } from '@dpdp/database';
import type { Job } from 'bullmq';
import type { WorkerEnv } from './env.js';
import { PermanentJobError, toSafeError } from './errors.js';
import { recordJobRun } from './job-runs.js';
import { log } from './log.js';
import {
  GOVERNANCE_JOB_KINDS,
  QUEUES,
  governanceJobOptions,
  type GovernanceJobData,
  type GovernanceJobKind,
  type Queues,
} from './queues.js';

export const GOVERNANCE_NIGHTLY = {
  queue: QUEUES.governance,
  name: 'governance-nightly',
  scheduler: 'nightly-governance',
} as const;

type Counts = Record<string, number>;

const RUNNERS: Record<
  GovernanceJobKind,
  (payload: TenantJobPayload, now: Date) => Promise<Counts>
> = {
  'evidence-expiry': async (payload, now) => ({ ...(await runEvidenceExpiryJob(payload, now)) }),
  'retention-review': async (payload, now) => ({ ...(await runRetentionReviewJob(payload, now)) }),
  'vendor-review': async (payload, now) => ({ ...(await runVendorReviewJob(payload, now)) }),
};

function isKind(name: string): name is GovernanceJobKind {
  return (GOVERNANCE_JOB_KINDS as readonly string[]).includes(name);
}

export interface FanOutOutcome {
  tenants: number;
  enqueued: number;
  failedTenants: number;
}

/** Adds one job per active tenant and kind. A tenant that cannot be enqueued does not stop the rest. */
export async function fanOutGovernanceJobs(
  env: WorkerEnv,
  queues: Pick<Queues, 'governance'>,
  now: Date = new Date(),
): Promise<FanOutOutcome> {
  const day = now.toISOString().slice(0, 10);
  const tenantIds = await listActiveTenantIds();
  const outcome: FanOutOutcome = { tenants: tenantIds.length, enqueued: 0, failedTenants: 0 };
  for (const tenantId of tenantIds) {
    try {
      const payload: GovernanceJobData = systemJobPayload(tenantId);
      for (const kind of GOVERNANCE_JOB_KINDS) {
        await queues.governance.add(kind, payload, governanceJobOptions(env, kind, tenantId, day));
        outcome.enqueued += 1;
      }
    } catch {
      outcome.failedTenants += 1;
      log('error', 'governance_fanout_failed', { tenantId, code: 'enqueue_failed' });
    }
  }
  return outcome;
}

/** One kind for one tenant. Records a job_runs row; throws only a short machine code. */
export async function processGovernanceJob(
  job: Pick<Job<GovernanceJobData>, 'data' | 'id' | 'name' | 'attemptsMade' | 'opts'>,
  now: Date = new Date(),
): Promise<Counts> {
  if (!isKind(job.name)) throw new PermanentJobError('unknown_job');
  const kind = job.name;
  const payload: TenantJobPayload = {
    tenantId: job.data.tenantId,
    requestId: job.data.requestId,
    triggeredBy: job.data.triggeredBy,
  };
  const jobId = String(job.id ?? `${kind}-${payload.tenantId}`);
  const attempts = job.attemptsMade + 1;
  const last = attempts >= (job.opts.attempts ?? 1);
  const base = { queue: QUEUES.governance, jobName: kind, jobId, attempts };
  try {
    await recordJobRun(payload, { ...base, status: 'RUNNING', summary: {} });
    const counts = await RUNNERS[kind](payload, now);
    await recordJobRun(payload, { ...base, status: 'SUCCEEDED', summary: counts });
    return counts;
  } catch (err) {
    const safe = toSafeError(err);
    const permanent = safe instanceof PermanentJobError;
    await recordJobRun(payload, {
      ...base,
      status: permanent || last ? 'FAILED' : 'QUEUED',
      summary: {},
      error: safe.code,
    }).catch(() => undefined);
    throw safe;
  }
}

export async function scheduleGovernanceJobs(env: WorkerEnv, queues: Queues): Promise<void> {
  await queues.governance.upsertJobScheduler(
    GOVERNANCE_NIGHTLY.scheduler,
    { pattern: env.GOVERNANCE_CRON, tz: 'UTC' },
    {
      name: GOVERNANCE_NIGHTLY.name,
      data: {},
      opts: { attempts: 3, backoff: { type: 'exponential', delay: 60_000 }, removeOnComplete: 30 },
    },
  );
}
