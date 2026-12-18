import { TenantJobError, withTenantJob, type JobStatus } from '@dpdp/database';
import type { TenantJobPayload } from '@dpdp/database';

export interface JobRunUpdate {
  queue: string;
  jobName: string;
  jobId: string;
  status: JobStatus;
  attempts: number;
  /** Identifiers only. */
  summary: Record<string, string | number | boolean | null>;
  /** A machine code, never a message (CHECK ck_job_run_error_code). */
  error?: string | null;
}

/**
 * Records a job in job_runs under the job's tenant. A closed tenant has nothing to record, so that
 * is not an error.
 */
export async function recordJobRun(payload: TenantJobPayload, update: JobRunUpdate): Promise<void> {
  const now = new Date();
  try {
    await withTenantJob(payload, async (db, ctx) => {
      const base = {
        status: update.status,
        attempts: update.attempts,
        payloadSummary: update.summary,
        error: update.error ?? null,
      };
      const finished = update.status === 'SUCCEEDED' || update.status === 'FAILED';
      await db.jobRun.upsert({
        where: {
          tenantId_queue_jobId: {
            tenantId: ctx.tenantId,
            queue: update.queue,
            jobId: update.jobId,
          },
        },
        create: {
          tenantId: ctx.tenantId,
          queue: update.queue,
          jobName: update.jobName,
          jobId: update.jobId,
          ...base,
          startedAt: update.status === 'RUNNING' ? now : null,
          finishedAt: finished ? now : null,
        },
        update: {
          ...base,
          ...(update.status === 'RUNNING' ? { startedAt: now } : {}),
          ...(finished ? { finishedAt: now } : {}),
        },
      });
    });
  } catch (err) {
    if (err instanceof TenantJobError && err.code === 'tenant_closed') return;
    throw err;
  }
}
