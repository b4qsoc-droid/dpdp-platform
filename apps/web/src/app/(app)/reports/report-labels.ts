import type { Schemas } from '@dpdp/shared-types';

/** Message keys (messages/en.json `reports.kind`, `labels.jobStatus`, `reports.failure`). */
export const REPORT_LABEL_KEY: Record<Schemas['ReportKind'], string> = {
  READINESS: 'reports.kind.READINESS',
  CONTROLS_REGISTER: 'reports.kind.CONTROLS_REGISTER',
  TASKS: 'reports.kind.TASKS',
  AUDIT_TRAIL: 'reports.kind.AUDIT_TRAIL',
};

export const JOB_STATUS_LABEL_KEY: Record<Schemas['JobStatus'], string> = {
  QUEUED: 'labels.jobStatus.QUEUED',
  RUNNING: 'labels.jobStatus.RUNNING',
  SUCCEEDED: 'labels.jobStatus.SUCCEEDED',
  FAILED: 'labels.jobStatus.FAILED',
  CANCELLED: 'labels.jobStatus.CANCELLED',
};

/** Plain words for the machine codes a failed job stores. */
export const FAILURE_LABEL_KEY: Record<string, string> = {
  no_assessment: 'reports.failure.no_assessment',
  export_too_large: 'reports.failure.export_too_large',
  storage_unavailable: 'reports.failure.storage_unavailable',
  render_failed: 'reports.failure.render_failed',
};
