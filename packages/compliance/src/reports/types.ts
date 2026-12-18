/**
 * Report kinds (M34). The API names them in plain words; each maps to the report_type enum of
 * report_snapshots and to exactly one file format.
 */
import type { ReportFormat, ReportType } from '@dpdp/database';

export const REPORT_KINDS = ['READINESS', 'CONTROLS_REGISTER', 'TASKS', 'AUDIT_TRAIL'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

export interface ReportKindInfo {
  dbType: ReportType;
  format: Extract<ReportFormat, 'PDF' | 'CSV'>;
  contentType: string;
  extension: 'pdf' | 'csv';
  /** Used in the download file name (never user input). */
  slug: string;
  title: string;
}

export const REPORT_KIND_INFO: Readonly<Record<ReportKind, ReportKindInfo>> = {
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

/** Longest window an audit trail export may cover. */
export const AUDIT_EXPORT_MAX_DAYS = 366;
/** Most rows one export may hold. Beyond it the job fails (`export_too_large`) instead of cutting rows. */
export const EXPORT_MAX_ROWS = 100_000;

export const AUDIT_ROLES: ReadonlySet<string> = new Set(['CLIENT_ADMIN', 'AUDITOR']);
