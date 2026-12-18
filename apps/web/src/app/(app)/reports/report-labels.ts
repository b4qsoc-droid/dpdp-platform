import type { Schemas } from '@dpdp/shared-types';

export const REPORT_LABEL: Record<Schemas['ReportKind'], string> = {
  READINESS: 'Readiness report (PDF)',
  CONTROLS_REGISTER: 'Controls register (CSV)',
  TASKS: 'Tasks (CSV)',
  AUDIT_TRAIL: 'Audit trail export (CSV)',
};

export const JOB_STATUS_LABEL: Record<Schemas['JobStatus'], string> = {
  QUEUED: 'Queued',
  RUNNING: 'Generating',
  SUCCEEDED: 'Ready',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
};

/** Plain words for the machine codes a failed job stores. */
export const FAILURE_LABEL: Record<string, string> = {
  no_assessment: 'There is no assessment to report on yet.',
  export_too_large:
    'The export is larger than the limit. Choose a shorter date range and try again.',
  storage_unavailable: 'The file store was not reachable. Try again.',
  render_failed: 'The PDF could not be produced. Try again.',
};
