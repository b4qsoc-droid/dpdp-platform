/**
 * Report kinds (M34). The API names them in plain words; each maps to the report_type enum of
 * report_snapshots and to exactly one file format.
 */
import type { ReportFormat, ReportType } from '@dpdp/database';

export const REPORT_KINDS = ['READINESS', 'CONTROLS_REGISTER', 'TASKS', 'AUDIT_TRAIL'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

export interface ReportKindInfo {
  dbType: ReportType;
  format: Extract<ReportFormat, 'PDF' | 'CSV' | 'MARKDOWN'>;
  contentType: string;
  extension: 'pdf' | 'csv' | 'md';
  /** Used in the download file name (never user input). */
  slug: string;
  title: string;
}

export const REPORT_KIND_INFO: Readonly<
  Record<ReportKind, ReportKindInfo & { format: 'PDF' | 'CSV' }>
> = {
  READINESS: {
    dbType: 'READINESS',
    format: 'PDF',
    contentType: 'application/pdf',
    extension: 'pdf',
    slug: 'readiness',
    title: 'Readiness report',
  },
  CONTROLS_REGISTER: {
    dbType: 'CONTROL_MATRIX',
    format: 'CSV',
    contentType: 'text/csv; charset=utf-8',
    extension: 'csv',
    slug: 'controls-register',
    title: 'Controls register',
  },
  TASKS: {
    dbType: 'TASK_REGISTER',
    format: 'CSV',
    contentType: 'text/csv; charset=utf-8',
    extension: 'csv',
    slug: 'tasks',
    title: 'Tasks',
  },
  AUDIT_TRAIL: {
    dbType: 'AUDIT_LOG',
    format: 'CSV',
    contentType: 'text/csv; charset=utf-8',
    extension: 'csv',
    slug: 'audit-trail',
    title: 'Audit trail export',
  },
};

export const kindOfDbType = (type: ReportType): ReportKind | null =>
  REPORT_KINDS.find((k) => REPORT_KIND_INFO[k].dbType === type) ?? null;

/**
 * Document exports (M28) are report jobs too, so the same worker renders, stores and hashes them. They are
 * requested and listed per document (`/documents/{id}/exports`), never through `/reports`.
 */
export const DOCUMENT_EXPORT_KINDS = ['DOCUMENT_PDF', 'DOCUMENT_MARKDOWN'] as const;
export type DocumentExportKind = (typeof DOCUMENT_EXPORT_KINDS)[number];
export type JobKind = ReportKind | DocumentExportKind;

export const JOB_KIND_INFO: Readonly<Record<JobKind, ReportKindInfo>> = {
  ...REPORT_KIND_INFO,
  DOCUMENT_PDF: {
    dbType: 'DOCUMENT',
    format: 'PDF',
    contentType: 'application/pdf',
    extension: 'pdf',
    slug: 'document',
    title: 'Document',
  },
  DOCUMENT_MARKDOWN: {
    dbType: 'DOCUMENT',
    format: 'MARKDOWN',
    contentType: 'text/markdown; charset=utf-8',
    extension: 'md',
    slug: 'document',
    title: 'Document',
  },
};

export const isDocumentExportKind = (kind: JobKind): kind is DocumentExportKind =>
  (DOCUMENT_EXPORT_KINDS as readonly string[]).includes(kind);

/** The job kind of a stored snapshot, or null for a type this code does not generate. */
export function jobKindOf(type: ReportType, format: ReportFormat): JobKind | null {
  if (type === 'DOCUMENT') {
    if (format === 'PDF') return 'DOCUMENT_PDF';
    if (format === 'MARKDOWN') return 'DOCUMENT_MARKDOWN';
    return null;
  }
  return kindOfDbType(type);
}

/** Longest window an audit trail export may cover. */
export const AUDIT_EXPORT_MAX_DAYS = 366;
/** Most rows one export may hold. Beyond it the job fails (`export_too_large`) instead of cutting rows. */
export const EXPORT_MAX_ROWS = 100_000;

export const AUDIT_ROLES: ReadonlySet<string> = new Set(['CLIENT_ADMIN', 'AUDITOR']);
