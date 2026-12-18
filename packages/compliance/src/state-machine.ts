/**
 * Control status state machine (blueprint p.15):
 *
 *   UNKNOWN -> GAP | PARTIAL | IN_REVIEW
 *   GAP <-> PARTIAL, either -> IN_REVIEW
 *   IN_REVIEW -> VERIFIED | FAILED | GAP | PARTIAL
 *   FAILED -> GAP | PARTIAL | IN_REVIEW
 *   VERIFIED -> EXPIRED | IN_REVIEW
 *   EXPIRED -> IN_REVIEW | GAP | PARTIAL
 *
 * Nothing goes back to UNKNOWN. Not-applicable is not a status: it is the applicability column, which
 * only an approver can set (see controls.ts). VERIFIED additionally needs accepted evidence (the
 * EvidencePort); that check lives with the service because it needs the database.
 */
export type ControlStatusValue =
  'UNKNOWN' | 'GAP' | 'PARTIAL' | 'IN_REVIEW' | 'VERIFIED' | 'FAILED' | 'EXPIRED';

export const CONTROL_STATUSES: readonly ControlStatusValue[] = [
  'UNKNOWN',
  'GAP',
  'PARTIAL',
  'IN_REVIEW',
  'VERIFIED',
  'FAILED',
  'EXPIRED',
];

export const CONTROL_TRANSITIONS: Readonly<
  Record<ControlStatusValue, readonly ControlStatusValue[]>
> = {
  UNKNOWN: ['GAP', 'PARTIAL', 'IN_REVIEW'],
  GAP: ['PARTIAL', 'IN_REVIEW'],
  PARTIAL: ['GAP', 'IN_REVIEW'],
  IN_REVIEW: ['VERIFIED', 'FAILED', 'GAP', 'PARTIAL'],
  FAILED: ['GAP', 'PARTIAL', 'IN_REVIEW'],
  VERIFIED: ['EXPIRED', 'IN_REVIEW'],
  EXPIRED: ['IN_REVIEW', 'GAP', 'PARTIAL'],
};

/** Outcomes of a review: only an approver (the `approve` action) may record them. */
export const REVIEWER_ONLY_TARGETS: ReadonlySet<ControlStatusValue> = new Set([
  'VERIFIED',
  'FAILED',
  'EXPIRED',
]);

export const canTransition = (from: ControlStatusValue, to: ControlStatusValue): boolean =>
  CONTROL_TRANSITIONS[from].includes(to);

/** A VERIFIED control whose evidence/review window has passed counts as EXPIRED, whether or not the sweep ran. */
export function effectiveStatus(
  control: { status: ControlStatusValue; expiresAt: Date | null },
  now: Date,
): ControlStatusValue {
  return control.status === 'VERIFIED' && control.expiresAt && control.expiresAt <= now
    ? 'EXPIRED'
    : control.status;
}
