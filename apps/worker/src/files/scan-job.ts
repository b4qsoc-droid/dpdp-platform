/**
 * The `files` queue (malware scanning of uploads).
 *
 *   sweep   every FILE_SCAN_INTERVAL_MS: app_pending_file_scans() lists uploads that still need a verdict
 *           (ids only); one job per file is added (job id = file id, so a file is queued at most once).
 *   job     1. read the file row (transaction); only a PENDING/ERROR upload still in the quarantine bucket
 *              is scanned. An object that is not uploaded yet is skipped and found again by the next sweep.
 *           2. stream the object from quarantine to the scanner (no transaction open).
 *           3. record the verdict through ScanResultRecorder (transaction). INFECTED is quarantined for good:
 *              the object is deleted, the row says INFECTED and `file.quarantined` is audited. The object
 *              never leaves the quarantine bucket unless the verdict is CLEAN.
 * A scanner that cannot be reached throws: the file keeps its status and BullMQ retries.
 */
import {
  isUuid,
  listPendingFileScans,
  systemJobPayload,
  withTenantJob,
  writeAuditEvent,
} from '@dpdp/database';
import type { ObjectStorage } from '@dpdp/storage';
import type { Job, JobsOptions } from 'bullmq';
import type { WorkerEnv } from '../env.js';
import { PermanentJobError, toSafeError } from '../errors.js';
import { recordJobRun } from '../job-runs.js';
import { log } from '../log.js';
import { QUEUES, type FileScanJobData, type Queues } from '../queues.js';
import type { ScanResultRecorder } from './recorder.js';
import type { FileScanner, ScanVerdict } from './scanner.js';

export interface FileScanDeps {
  storage: ObjectStorage;
  scanner: FileScanner;
  recorder: ScanResultRecorder;
  now?: () => Date;
}

export const scanJobOptions: JobsOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: true,
  removeOnFail: true,
};

export interface SweepOutcome {
  found: number;
  queued: number;
}

export async function runFileScanSweep(
  env: WorkerEnv,
  queues: Queues,
  now: Date = new Date(),
): Promise<SweepOutcome> {
  const pending = await listPendingFileScans(now, env.FILE_SCAN_BATCH_SIZE);
  for (const p of pending) {
    await queues.files.add(
      'scan-file',
      { ...systemJobPayload(p.tenantId), fileObjectId: p.fileObjectId },
      { ...scanJobOptions, jobId: p.fileObjectId },
    );
  }
  return { found: pending.length, queued: pending.length };
}

export interface ScanOutcome {
  status: 'scanned' | 'skipped';
  verdict?: ScanVerdict;
  reason?: string;
}

export async function processFileScanJob(
  job: Pick<Job<FileScanJobData>, 'data' | 'id' | 'attemptsMade' | 'opts'>,
  deps: FileScanDeps,
): Promise<ScanOutcome> {
  const payload = {
    tenantId: job.data.tenantId,
    requestId: job.data.requestId,
    triggeredBy: job.data.triggeredBy,
  };
  const fileObjectId = job.data.fileObjectId;
  if (!isUuid(fileObjectId)) throw new PermanentJobError('invalid_payload');
  const jobId = String(job.id ?? fileObjectId);
  const attempts = job.attemptsMade + 1;
  const last = attempts >= (job.opts.attempts ?? 1);
  const now = () => (deps.now ?? (() => new Date()))();
  const summary = { fileObjectId };
  const run = (
    status: 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'QUEUED',
    extra: Record<string, string> = {},
    error?: string,
  ) =>
    recordJobRun(payload, {
      queue: QUEUES.files,
      jobName: 'scan-file',
      jobId,
      status,
      attempts,
      summary: { ...summary, ...extra },
      ...(error ? { error } : {}),
    });

  try {
    await run('RUNNING');
    const file = await withTenantJob(payload, (db, ctx) =>
      db.fileObject.findFirst({
        where: { id: fileObjectId, tenantId: ctx.tenantId },
        select: {
          id: true,
          bucket: true,
          objectKey: true,
          scanStatus: true,
          purpose: true,
          deletedAt: true,
        },
      }),
    );
    const skip = async (reason: string): Promise<ScanOutcome> => {
      await run('SUCCEEDED', { skipped: reason });
      return { status: 'skipped', reason };
    };
    if (!file) return skip('not_found');
    if (file.deletedAt || file.purpose === 'REPORT') return skip('not_scannable');
    if (file.scanStatus !== 'PENDING' && file.scanStatus !== 'ERROR') return skip('already_final');
    if (file.bucket !== deps.storage.buckets.quarantine) return skip('not_in_quarantine');

    const ref = { bucket: file.bucket, key: file.objectKey };
    const opened = await deps.storage.openStream(ref);
    if (!opened) return skip('not_uploaded_yet');
    const verdict = await deps.scanner.scan(opened.stream, opened.sizeBytes);

    await withTenantJob(payload, async (db, ctx) => {
      await deps.recorder.record(db, ctx, deps.storage, file.id, verdict, now());
      if (verdict === 'INFECTED') {
        await deps.storage.delete(ref); // idempotent; the object must not outlive the verdict
        await writeAuditEvent(db, ctx, {
          action: 'file.quarantined',
          targetType: 'file_object',
          targetId: file.id,
          metadata: { scan_status: verdict },
        });
      }
    });
    await run('SUCCEEDED', { verdict });
    return { status: 'scanned', verdict };
  } catch (err) {
    const safe = toSafeError(err);
    const permanent = safe instanceof PermanentJobError;
    await run(permanent || last ? 'FAILED' : 'QUEUED', {}, safe.code).catch(() => undefined);
    log('warn', 'file_scan_failed', { fileObjectId, code: safe.code, attempt: attempts });
    throw safe;
  }
}
