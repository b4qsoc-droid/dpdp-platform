/**
 * Readiness engine (M40, blueprint p.10). Pure: it computes from the controls it is given.
 *
 *   score = verified applicable controls / all applicable controls
 *
 * "Applicable" is everything except controls whose not-applicable status an approver confirmed
 * (NOT_APPLICABLE_APPROVED). A control that is still UNDETERMINED (a question is unanswered) or only
 * NOT_APPLICABLE_PROPOSED stays in the denominator. Any open mandatory control blocks "ready for final
 * assessment"; so does any control whose applicability is still undetermined (the scope is not known).
 * With no applicable control the result is never "ready".
 *
 * This is a readiness score, not a legal opinion. The wording is fixed here so every surface says it.
 */
import { effectiveStatus, type ControlStatusValue } from './state-machine.js';

export const READINESS_LABEL = 'Readiness score, not a legal opinion';

export type ApplicabilityValue =
  'UNDETERMINED' | 'APPLICABLE' | 'NOT_APPLICABLE_PROPOSED' | 'NOT_APPLICABLE_APPROVED';

export interface ReadinessControl {
  id: string;
  code: string;
  isMandatory: boolean;
  category: string;
  rule6Clause: string | null;
  applicability: ApplicabilityValue;
  status: ControlStatusValue;
  expiresAt: Date | null;
  /** Earliest effective date of the requirements the control serves, if any is still in the future. */
  futureEffectiveAt: Date | null;
}

export type BlockerReason = ControlStatusValue | 'APPLICABILITY_UNDETERMINED';

export type Blocker =
  | {
      kind: 'MANDATORY_CONTROL_OPEN';
      control_id: string;
      control_code: string;
      reason: BlockerReason;
    }
  | { kind: 'APPLICABILITY_UNDETERMINED'; count: number };

export interface Limitation {
  code: string;
  message: string;
  count: number | null;
}

export interface ClauseCounts {
  applicable: number;
  verified: number;
  open_mandatory: number;
}

export interface ReadinessComputation {
  applicableCount: number;
  verifiedCount: number;
  undeterminedCount: number;
  openMandatoryCount: number;
  excludedNaCount: number;
  naPendingCount: number;
  scorePercent: number;
  ready: boolean;
  blockers: Blocker[];
  limitations: Limitation[];
  byStatus: Record<ControlStatusValue, number>;
  byRule6Clause: Record<string, ClauseCounts>;
  byCategory: Record<string, ClauseCounts>;
}

const ZERO_STATUS: Record<ControlStatusValue, number> = {
  UNKNOWN: 0,
  GAP: 0,
  PARTIAL: 0,
  IN_REVIEW: 0,
  VERIFIED: 0,
  FAILED: 0,
  EXPIRED: 0,
};

export interface ReadinessInput {
  controls: readonly ReadinessControl[];
  /** Questions of the pinned catalogue version that have no answer yet. */
  unansweredQuestions: number;
  now: Date;
}

export function computeReadiness({
  controls,
  unansweredQuestions,
  now,
}: ReadinessInput): ReadinessComputation {
  const byStatus = { ...ZERO_STATUS };
  const byRule6Clause: Record<string, ClauseCounts> = {};
  const byCategory: Record<string, ClauseCounts> = {};
  const blockers: Blocker[] = [];
  let applicableCount = 0;
  let verifiedCount = 0;
  let undeterminedCount = 0;
  let openMandatoryCount = 0;
  let excludedNaCount = 0;
  let naPendingCount = 0;
  let expiredCount = 0;
  let futureCount = 0;

  const bump = (
    bucket: Record<string, ClauseCounts>,
    key: string,
    verified: boolean,
    openMandatory: boolean,
  ) => {
    const row = (bucket[key] ??= { applicable: 0, verified: 0, open_mandatory: 0 });
    row.applicable += 1;
    if (verified) row.verified += 1;
    if (openMandatory) row.open_mandatory += 1;
  };

  for (const control of controls) {
    if (control.applicability === 'NOT_APPLICABLE_APPROVED') {
      excludedNaCount += 1;
      continue;
    }
    const status = effectiveStatus(control, now);
    const verified = status === 'VERIFIED';
    const undetermined = control.applicability === 'UNDETERMINED';
    const open = control.isMandatory && !verified;
    applicableCount += 1;
    byStatus[status] += 1;
    if (verified) verifiedCount += 1;
    if (undetermined) undeterminedCount += 1;
    if (control.applicability === 'NOT_APPLICABLE_PROPOSED') naPendingCount += 1;
    if (status === 'EXPIRED') expiredCount += 1;
    if (control.futureEffectiveAt && control.futureEffectiveAt > now) futureCount += 1;
    if (open) {
      openMandatoryCount += 1;
      blockers.push({
        kind: 'MANDATORY_CONTROL_OPEN',
        control_id: control.id,
        control_code: control.code,
        reason: undetermined ? 'APPLICABILITY_UNDETERMINED' : status,
      });
    }
    bump(byCategory, control.category, verified, open);
    if (control.rule6Clause) bump(byRule6Clause, control.rule6Clause, verified, open);
  }
  if (undeterminedCount > 0) {
    blockers.push({ kind: 'APPLICABILITY_UNDETERMINED', count: undeterminedCount });
  }

  const scorePercent =
    applicableCount === 0 ? 0 : Math.round((verifiedCount / applicableCount) * 10000) / 100;
  const ready = applicableCount > 0 && openMandatoryCount === 0 && undeterminedCount === 0;

  const limitations: Limitation[] = [
    {
      code: 'NOT_A_LEGAL_OPINION',
      message:
        'This is a readiness score, not a legal opinion. It measures how many applicable controls have accepted evidence in this workspace; it does not say the organisation complies with any law.',
      count: null,
    },
    {
      code: 'MANUAL_STATUS',
      message:
        'Control statuses are entered and reviewed by people in this workspace. The platform does not test any control automatically.',
      count: null,
    },
  ];
  if (applicableCount === 0) {
    limitations.push({
      code: 'NO_APPLICABLE_CONTROLS',
      message:
        'No control is applicable (or every control is approved not applicable), so the score is 0 and nothing is ready.',
      count: null,
    });
  }
  if (unansweredQuestions > 0) {
    limitations.push({
      code: 'UNANSWERED_QUESTIONS',
      message:
        'Questionnaire questions are unanswered, so the controls that depend on them are undetermined.',
      count: unansweredQuestions,
    });
  }
  if (undeterminedCount > 0) {
    limitations.push({
      code: 'UNDETERMINED_CONTROLS',
      message: 'Controls whose applicability is undetermined count as applicable and not verified.',
      count: undeterminedCount,
    });
  }
  if (naPendingCount > 0) {
    limitations.push({
      code: 'NOT_APPLICABLE_PENDING_APPROVAL',
      message:
        'Controls proposed as not applicable still count until an approver confirms them with a rationale.',
      count: naPendingCount,
    });
  }
  if (expiredCount > 0) {
    limitations.push({
      code: 'EXPIRED_CONTROLS',
      message:
        'Controls whose evidence or review window has passed count as expired, not verified.',
      count: expiredCount,
    });
  }
  if (futureCount > 0) {
    limitations.push({
      code: 'REQUIREMENTS_NOT_YET_EFFECTIVE',
      message: 'Controls serving requirements with a later effective date are still counted.',
      count: futureCount,
    });
  }

  return {
    applicableCount,
    verifiedCount,
    undeterminedCount,
    openMandatoryCount,
    excludedNaCount,
    naPendingCount,
    scorePercent,
    ready,
    blockers,
    limitations,
    byStatus,
    byRule6Clause,
    byCategory,
  };
}
