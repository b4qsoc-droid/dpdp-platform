/**
 * Report jobs (M34), database side. The API (packages/auth) calls requestReport / listReports / getReport;
 * the worker calls beginReport, completeReport and failReport around rendering and uploading, so the
 * transaction is never held open while a browser renders a PDF or S3 answers.
 *
 *   QUEUED  -> RUNNING  (beginReport: reads the data, builds the content)
 *   RUNNING -> SUCCEEDED (completeReport: stores the file record and the content hash; then immutable)
 *   QUEUED|RUNNING -> FAILED (failReport: a machine code, never a message)
 */
import { isUuid, type Prisma, type ReportType, type TenantDb } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import { resolveAssessment } from '../assessments.js';
import { DAY_MS, iso, lockKey, pageOf, type PageArgs, type Scope } from '../common.js';
import { ComplianceError, notFound } from '../errors.js';
import {
  buildReport,
  reportFileName,
  type BuiltReport,
  type ReportRequestParams,
} from './build.js';
import { buildDocumentExport } from '../documents/export.js';
import {
  AUDIT_EXPORT_MAX_DAYS,
  JOB_KIND_INFO,
  REPORT_KIND_INFO,
  REPORT_KINDS,
  isDocumentExportKind,
  jobKindOf,
  kindOfDbType,
  type JobKind,
  type ReportKind,
} from './types.js';

/** At most this many reports of one workspace may be waiting or running at once. */
export const MAX_REPORTS_IN_PROGRESS = 5;

export type ReportView = Schemas['Report'];

const SELECT = {
  id: true,
  reportType: true,
  format: true,
  status: true,
  parameters: true,
  assessmentId: true,
  sha256: true,
  limitations: true,
  errorCode: true,
  rowCount: true,
  requestedById: true,
  generatedAt: true,
  createdAt: true,
  fileObject: { select: { displayName: true, sizeBytes: true } },
} satisfies Prisma.ReportSnapshotSelect;
type Row = Prisma.ReportSnapshotGetPayload<{ select: typeof SELECT }>;

function view(row: Row): ReportView | null {
  const kind = kindOfDbType(row.reportType);
  if (!kind) return null;
  const p = row.parameters as { from?: string | null; to?: string | null };
  return {
    id: row.id,
    type: kind,
    format: REPORT_KIND_INFO[kind].format,
    status: row.status,
    from: p.from ?? null,
    to: p.to ?? null,
    assessment_id: row.assessmentId,
    requested_by_id: row.requestedById,
    requested_at: row.createdAt.toISOString(),
    generated_at: iso(row.generatedAt),
    sha256: row.sha256,
    row_count: row.rowCount,
    size_bytes: row.fileObject ? Number(row.fileObject.sizeBytes) : null,
    file_name: row.fileObject?.displayName ?? null,
    limitations: row.limitations ? row.limitations.split('\n') : [],
    error_code: row.errorCode,
  };
}

const dbTypes = (kinds: readonly ReportKind[]): ReportType[] =>
  kinds.map((k) => REPORT_KIND_INFO[k].dbType);

export interface RequestReportInput {
  kind: ReportKind;
  from?: Date | undefined;
  to?: Date | undefined;
  assessmentId?: string | undefined;
}

export async function requestReport(
  db: TenantDb,
  scope: Scope,
  input: RequestReportInput,
  allowedKinds: readonly ReportKind[],
): Promise<ReportView> {
  if (!allowedKinds.includes(input.kind)) {
    throw new ComplianceError(
      'forbidden',
      'role_not_permitted',
      'Your role may not request this report',
    );
  }
  const info = REPORT_KIND_INFO[input.kind];
  let from: Date | null = null;
  let to: Date | null = null;
  if (input.kind === 'AUDIT_TRAIL') {
    if (!input.from || !input.to) {
      throw new ComplianceError('validation', 'date_range_required', 'from and to are required');
    }
    from = input.from;
    to = input.to;
    if (from >= to)
      throw new ComplianceError('validation', 'invalid_date_range', 'from must be before to');
    if (to.getTime() - from.getTime() > AUDIT_EXPORT_MAX_DAYS * DAY_MS) {
      throw new ComplianceError(
        'validation',
        'date_range_too_long',
        `The range may cover at most ${AUDIT_EXPORT_MAX_DAYS} days`,
      );
    }
    if (to.getTime() > scope.now.getTime() + DAY_MS) {
      throw new ComplianceError('validation', 'invalid_date_range', 'to is in the future');
    }
  } else if (input.from || input.to) {
    throw new ComplianceError(
      'validation',
      'unexpected_date_range',
      'This report has no date range',
    );
  }
  let assessmentId: string | null = null;
  if (input.assessmentId) {
    if (input.kind === 'AUDIT_TRAIL' || input.kind === 'TASKS') {
      throw new ComplianceError(
        'validation',
        'unexpected_assessment',
        'This report has no assessment',
      );
    }
    assessmentId = (await resolveAssessment(db, scope.tenantId, input.assessmentId))!.id;
  } else if (input.kind === 'READINESS' || input.kind === 'CONTROLS_REGISTER') {
    // The default (the latest assessment) is pinned now, so the report record always names the
    // assessment it covers. With none yet, the job fails with no_assessment as before.
    assessmentId = (await resolveAssessment(db, scope.tenantId, null))?.id ?? null;
  }
  await lockKey(db, `reports:${scope.tenantId}`);
  const inProgress = await db.reportSnapshot.count({
    where: { tenantId: scope.tenantId, status: { in: ['QUEUED', 'RUNNING'] } },
  });
  if (inProgress >= MAX_REPORTS_IN_PROGRESS) {
    throw new ComplianceError(
      'conflict',
      'too_many_reports_in_progress',
      'Wait for the reports already running to finish',
    );
  }
  const row = await db.reportSnapshot.create({
    data: {
      tenantId: scope.tenantId,
      reportType: info.dbType,
      format: info.format,
      status: 'QUEUED',
      parameters: { from: from?.toISOString() ?? null, to: to?.toISOString() ?? null },
      assessmentId,
      requestedById: scope.userId,
    },
    select: SELECT,
  });
  await scope.effects.audit(db, {
    action: 'report.requested',
    targetType: 'report_snapshot',
    targetId: row.id,
    metadata: { reportType: info.dbType, format: info.format },
  });
  await scope.effects.emit(db, {
    type: 'report.requested',
    aggregateType: 'report_snapshot',
    aggregateId: row.id,
    data: { report_id: row.id, report_type: input.kind, format: info.format },
  });
  return view(row)!;
}

export async function listReports(
  db: TenantDb,
  scope: Scope,
  allowedKinds: readonly ReportKind[],
  page: PageArgs,
): Promise<{ data: ReportView[]; next_cursor: string | null }> {
  const rows = await db.reportSnapshot.findMany({
    where: {
      tenantId: scope.tenantId,
      reportType: { in: dbTypes(allowedKinds) },
      ...(page.cursor ? { id: { lt: page.cursor } } : {}),
    },
    select: SELECT,
    orderBy: { id: 'desc' },
    take: page.limit + 1,
  });
  const { data, next_cursor } = pageOf(rows, page.limit, (r) => r.id);
  return { data: data.flatMap((r) => view(r) ?? []), next_cursor };
}

export interface ReportDownload {
  report: ReportView;
  bucket: string;
  objectKey: string;
  fileName: string;
}

/** A report the role may see. SUCCEEDED ones carry the storage reference for the signed URL. */
export async function getReport(
  db: TenantDb,
  scope: Scope,
  id: string,
  allowedKinds: readonly ReportKind[],
): Promise<{ report: ReportView; file: { bucket: string; objectKey: string } | null }> {
  if (!isUuid(id)) throw notFound();
  const row = await db.reportSnapshot.findFirst({
    where: { id, tenantId: scope.tenantId, reportType: { in: dbTypes(allowedKinds) } },
    select: {
      ...SELECT,
      fileObject: { select: { displayName: true, sizeBytes: true, bucket: true, objectKey: true } },
    },
  });
  const report = row && view(row);
  if (!row || !report) throw notFound();
  const file =
    row.status === 'SUCCEEDED' && row.fileObject
      ? { bucket: row.fileObject.bucket, objectKey: row.fileObject.objectKey }
      : null;
  return { report, file };
}

// ---- Worker side -----------------------------------------------------------------------------

export const reportObjectKey = (tenantId: string, reportId: string, kind: JobKind): string =>
  `t/${tenantId}/reports/${reportId}.${JOB_KIND_INFO[kind].extension}`;

export type BeginResult =
  | { run: false; reason: 'not_found' | 'already_done' }
  | {
      run: true;
      kind: JobKind;
      built: BuiltReport;
      fileName: string;
      contentType: string;
    };

export async function beginReport(
  db: TenantDb,
  scope: Scope,
  reportId: string,
  workspaceName: string,
): Promise<BeginResult> {
  await lockKey(db, `report:${reportId}`);
  const row = await db.reportSnapshot.findFirst({
    where: { id: reportId, tenantId: scope.tenantId },
    select: {
      id: true,
      reportType: true,
      format: true,
      status: true,
      parameters: true,
      assessmentId: true,
    },
  });
  if (!row) return { run: false, reason: 'not_found' };
  if (row.status !== 'QUEUED' && row.status !== 'RUNNING')
    return { run: false, reason: 'already_done' };
  const kind = jobKindOf(row.reportType, row.format);
  if (!kind) return { run: false, reason: 'not_found' };
  await db.reportSnapshot.update({
    where: { tenantId_id: { tenantId: scope.tenantId, id: row.id } },
    data: { status: 'RUNNING' },
  });
  if (isDocumentExportKind(kind)) {
    const built = await buildDocumentExport(db, scope, row.parameters, kind, workspaceName);
    return {
      run: true,
      kind,
      built,
      fileName: built.fileName,
      contentType: JOB_KIND_INFO[kind].contentType,
    };
  }
  const p = row.parameters as { from?: string | null; to?: string | null };
  const params: ReportRequestParams = {
    from: p.from ?? null,
    to: p.to ?? null,
    assessmentId: row.assessmentId,
  };
  const built = await buildReport(db, scope, row.id, kind, params, workspaceName);
  return {
    run: true,
    kind,
    built,
    fileName: reportFileName(kind, scope.now),
    contentType: REPORT_KIND_INFO[kind].contentType,
  };
}

export interface CompleteInput {
  kind: JobKind;
  bucket: string;
  objectKey: string;
  sha256: string;
  sizeBytes: number;
  fileName: string;
  rowCount: number | null;
  limitations: string;
  jobRunId: string;
}

export async function completeReport(
  db: TenantDb,
  scope: Scope,
  reportId: string,
  input: CompleteInput,
): Promise<void> {
  const info = JOB_KIND_INFO[input.kind];
  const file = await db.fileObject.create({
    data: {
      tenantId: scope.tenantId,
      purpose: 'REPORT',
      bucket: input.bucket,
      objectKey: input.objectKey,
      sha256: input.sha256,
      sizeBytes: BigInt(input.sizeBytes),
      mimeType: info.contentType.split(';')[0]!,
      displayName: input.fileName,
      uploadedById: null,
    },
    select: { id: true },
  });
  await db.reportSnapshot.update({
    where: { tenantId_id: { tenantId: scope.tenantId, id: reportId } },
    data: {
      status: 'SUCCEEDED',
      fileObjectId: file.id,
      sha256: input.sha256,
      generatedAt: scope.now,
      rowCount: input.rowCount,
      limitations: input.limitations,
      jobRunId: input.jobRunId,
      errorCode: null,
    },
  });
  await scope.effects.audit(db, {
    action: 'report.generated',
    targetType: 'report_snapshot',
    targetId: reportId,
    metadata: { reportType: info.dbType, format: info.format, rowCount: input.rowCount },
  });
  await scope.effects.emit(db, {
    type: 'report.ready',
    aggregateType: 'report_snapshot',
    aggregateId: reportId,
    data: { report_id: reportId, job_id: input.jobRunId },
  });
}

export async function failReport(
  db: TenantDb,
  scope: Scope,
  reportId: string,
  errorCode: string,
): Promise<void> {
  const done = await db.reportSnapshot.updateMany({
    where: { id: reportId, tenantId: scope.tenantId, status: { in: ['QUEUED', 'RUNNING'] } },
    data: { status: 'FAILED', errorCode },
  });
  if (done.count === 1) {
    await scope.effects.audit(db, {
      action: 'report.failed',
      targetType: 'report_snapshot',
      targetId: reportId,
      metadata: { errorCode },
    });
  }
}

export { REPORT_KINDS };
