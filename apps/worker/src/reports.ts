/**
 * The `reports` queue worker (M34). One job per report snapshot; three short phases so no database
 * transaction is held open while Chromium renders or S3 answers:
 *   1. transaction: mark RUNNING, read the data, build the CSV text or the HTML;
 *   2. outside any transaction: render the PDF, hash the bytes, upload to the private reports bucket;
 *   3. transaction: store the file record, SHA-256 and generation time, audit it, emit report.ready.
 * A report that cannot succeed (no assessment, too many rows) is FAILED at once with a machine code and not
 * retried; anything else is retried by BullMQ and FAILED after the last attempt.
 */
import { createHash } from 'node:crypto';
import {
  ComplianceError,
  beginReport,
  completeReport,
  failReport,
  reportObjectKey,
  type BeginResult,
  type EvidencePort,
} from '@dpdp/compliance';
import { isUuid, withTenantJob } from '@dpdp/database';
import type { ObjectStorage } from '@dpdp/storage';
import type { Job } from 'bullmq';
import { PermanentJobError, toSafeError } from './errors.js';
import { recordJobRun } from './job-runs.js';
import { QUEUES, type ReportJobData } from './queues.js';
import type { PdfRenderer } from './pdf.js';
import { jobScope } from './scope.js';

export interface ReportDeps {
  storage: ObjectStorage;
  pdf: PdfRenderer;
  evidence?: EvidencePort;
  now?: () => Date;
}

export interface ReportOutcome {
  status: 'succeeded' | 'failed' | 'skipped';
  code?: string;
}

export async function processReportJob(
  job: Pick<Job<ReportJobData>, 'data' | 'id' | 'attemptsMade' | 'opts'>,
  deps: ReportDeps,
): Promise<ReportOutcome> {
  const payload = {
    tenantId: job.data.tenantId,
    requestId: job.data.requestId,
    triggeredBy: job.data.triggeredBy,
  };
  const reportId = job.data.reportId;
  if (!isUuid(reportId)) throw new PermanentJobError('invalid_payload');
  const jobId = String(job.id ?? reportId);
  const summary = { reportId };
  const attempts = job.attemptsMade + 1;
  const last = attempts >= (job.opts.attempts ?? 1);
  const now = () => (deps.now ?? (() => new Date()))();
  const run = (status: 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'QUEUED', error?: string) =>
    recordJobRun(payload, {
      queue: QUEUES.reports,
      jobName: 'generate-report',
      jobId,
      status,
      attempts,
      summary,
      ...(error ? { error } : {}),
    });

  try {
    await run('RUNNING');
    let begin: BeginResult;
    try {
      begin = await withTenantJob(payload, async (db, ctx) => {
        const tenant = await db.tenant.findUniqueOrThrow({
          where: { id: ctx.tenantId },
          select: { name: true },
        });
        return beginReport(db, jobScope(ctx, now(), deps.evidence), reportId, tenant.name);
      });
    } catch (error) {
      if (error instanceof ComplianceError) {
        // Not retryable: the same data would fail the same way. Say so on the report.
        await withTenantJob(payload, (db, ctx) =>
          failReport(db, jobScope(ctx, now(), deps.evidence), reportId, error.code),
        );
        await run('FAILED', error.code);
        return { status: 'failed', code: error.code };
      }
      throw error;
    }
    if (!begin.run) {
      await run('SUCCEEDED');
      return { status: 'skipped', code: begin.reason };
    }

    const content = begin.built.content;
    const bytes: Uint8Array =
      content.kind === 'html'
        ? await deps.pdf.render(content.html)
        : Buffer.from(content.text, 'utf8');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const bucket = deps.storage.buckets.reports;
    const objectKey = reportObjectKey(payload.tenantId, reportId, begin.kind);
    await deps.storage.put({ bucket, key: objectKey }, bytes, { contentType: begin.contentType });

    await withTenantJob(payload, async (db, ctx) => {
      const jobRun = await db.jobRun.findFirstOrThrow({
        where: { tenantId: ctx.tenantId, queue: QUEUES.reports, jobId },
        select: { id: true },
      });
      await completeReport(db, jobScope(ctx, now(), deps.evidence), reportId, {
        kind: begin.kind,
        bucket,
        objectKey,
        sha256,
        sizeBytes: bytes.byteLength,
        fileName: begin.fileName,
        rowCount: content.kind === 'csv' ? content.rowCount : null,
        limitations: begin.built.limitations,
        jobRunId: jobRun.id,
      });
    });
    await run('SUCCEEDED');
    return { status: 'succeeded' };
  } catch (err) {
    const safe = toSafeError(err);
    const permanent = safe instanceof PermanentJobError;
    if (permanent || last) {
      await withTenantJob(payload, (db, ctx) =>
        failReport(db, jobScope(ctx, now(), deps.evidence), reportId, safe.code),
      ).catch(() => undefined);
    }
    await run(permanent || last ? 'FAILED' : 'QUEUED', safe.code).catch(() => undefined);
    throw safe;
  }
}
