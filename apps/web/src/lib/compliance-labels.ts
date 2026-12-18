import type { Schemas } from '@dpdp/shared-types';

type ControlStatus = Schemas['ControlStatus'];
type ControlApplicability = Schemas['ControlApplicability'];

/** What every compliance screen shows with a score. The API sends the same words. */
export const READINESS_LABEL = 'Readiness score, not a legal opinion';

export const STATUS_LABEL: Record<ControlStatus, string> = {
  UNKNOWN: 'Unknown',
  GAP: 'Gap',
  PARTIAL: 'Partial',
  IN_REVIEW: 'In review',
  VERIFIED: 'Verified',
  FAILED: 'Failed',
  EXPIRED: 'Expired',
};

export const APPLICABILITY_LABEL: Record<ControlApplicability, string> = {
  APPLICABLE: 'Applicable',
  UNDETERMINED: 'Not yet determined',
  NOT_APPLICABLE_PROPOSED: 'Not applicable (proposed)',
  NOT_APPLICABLE_APPROVED: 'Not applicable (approved)',
};

export const TASK_STATUS_LABEL: Record<Schemas['TaskStatus'], string> = {
  OPEN: 'Open',
  IN_PROGRESS: 'In progress',
  BLOCKED: 'Blocked',
  DONE: 'Done',
  CANCELLED: 'Cancelled',
};
