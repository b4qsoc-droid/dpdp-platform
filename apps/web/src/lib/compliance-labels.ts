import type { Schemas } from '@dpdp/shared-types';

type ControlStatus = Schemas['ControlStatus'];
type ControlApplicability = Schemas['ControlApplicability'];

/**
 * Message keys (messages/en.json) for compliance values. Screens render `t(KEY[value])`.
 * The readiness label is what every compliance screen shows with a score; the API sends the same words.
 */
export const READINESS_LABEL_KEY = 'compliance.readinessLabel';

export const STATUS_LABEL_KEY: Record<ControlStatus, string> = {
  UNKNOWN: 'labels.controlStatus.UNKNOWN',
  GAP: 'labels.controlStatus.GAP',
  PARTIAL: 'labels.controlStatus.PARTIAL',
  IN_REVIEW: 'labels.controlStatus.IN_REVIEW',
  VERIFIED: 'labels.controlStatus.VERIFIED',
  FAILED: 'labels.controlStatus.FAILED',
  EXPIRED: 'labels.controlStatus.EXPIRED',
};

export const APPLICABILITY_LABEL_KEY: Record<ControlApplicability, string> = {
  APPLICABLE: 'labels.applicability.APPLICABLE',
  UNDETERMINED: 'labels.applicability.UNDETERMINED',
  NOT_APPLICABLE_PROPOSED: 'labels.applicability.NOT_APPLICABLE_PROPOSED',
  NOT_APPLICABLE_APPROVED: 'labels.applicability.NOT_APPLICABLE_APPROVED',
};

export const TASK_STATUS_LABEL_KEY: Record<Schemas['TaskStatus'], string> = {
  OPEN: 'labels.taskStatus.OPEN',
  IN_PROGRESS: 'labels.taskStatus.IN_PROGRESS',
  BLOCKED: 'labels.taskStatus.BLOCKED',
  DONE: 'labels.taskStatus.DONE',
  CANCELLED: 'labels.taskStatus.CANCELLED',
};
