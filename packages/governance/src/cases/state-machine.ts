/**
 * Guarded case state machine. Pure functions: the caller (a service inside withTenant) loads the
 * snapshot, calls applyCaseAction, then persists the new snapshot, the event row, the audit event
 * and any outbox event in ONE transaction. Nothing here touches the database or the clock.
 *
 * The transition tables are workflow design, not statutory text. Statutory periods (due dates)
 * come from the GRC-approved catalogue and arrive as `dueAt` on the snapshot.
 */
import type {
  CaseAction,
  CaseErrorCode,
  CaseEventDraft,
  CaseResult,
  CaseSnapshot,
  CaseStatus,
  CaseType,
  TransitionInput,
} from './types.js';
import { CASE_STATUSES } from './types.js';

type Table = Readonly<Record<string, readonly string[]>>;

const REVIEW_FLOW: Table = {
  open: ['in_review'],
  in_review: ['approved', 'action_required'],
  action_required: ['in_review'],
  approved: ['closed'],
  closed: [],
};

/** Allowed forward transitions. Anything not listed is refused. */
export const TRANSITIONS: Readonly<Record<CaseType, Table>> = {
  rights: {
    received: ['identity_pending'],
    identity_pending: ['verified'],
    verified: ['assigned'],
    assigned: ['in_progress'],
    in_progress: ['approved_action', 'reasoned_refusal'],
    approved_action: ['response'],
    reasoned_refusal: ['response'],
    response: ['closed'],
    closed: [],
  },
  grievance: {
    received: ['assigned'],
    assigned: ['in_progress'],
    in_progress: ['resolved'],
    resolved: ['closed'],
    closed: [],
  },
  erasure: {
    pending_review: ['blocked_by_hold', 'awaiting_advance_notice', 'approved', 'cancelled'],
    blocked_by_hold: ['pending_review', 'cancelled'],
    awaiting_advance_notice: ['approved', 'cancelled'],
    approved: ['in_progress', 'cancelled'],
    in_progress: ['completed', 'failed'],
    completed: [],
    failed: [],
    cancelled: [],
  },
  breach: {
    reported: ['triage'],
    triage: ['confirmed_breach', 'not_a_breach'],
    confirmed_breach: ['contained'],
    not_a_breach: ['closed'],
    contained: ['notifying'],
    notifying: ['closed'],
    closed: [],
  },
  retention_review: REVIEW_FLOW,
  register_review: REVIEW_FLOW,
};

/** Reopen: which states may be reopened and where the case goes back to. */
export const REOPEN: Readonly<
  Record<CaseType, { from: readonly string[]; to: CaseStatus } | null>
> = {
  rights: { from: ['closed'], to: 'in_progress' },
  grievance: { from: ['closed'], to: 'in_progress' },
  // A completed or cancelled erasure is final: a new task is created instead.
  erasure: { from: ['failed'], to: 'pending_review' },
  breach: { from: ['closed'], to: 'triage' },
  retention_review: { from: ['closed'], to: 'in_review' },
  register_review: { from: ['closed'], to: 'in_review' },
};

/** States with no way forward except reopen (or nothing at all). */
export function isTerminal(type: CaseType, status: CaseStatus): boolean {
  const next = TRANSITIONS[type][status];
  return next === undefined || next.length === 0;
}

/** Targets that must carry a written reason (refusals, rejections, cancellations, failures). */
const REASON_REQUIRED: Readonly<Record<CaseType, readonly string[]>> = {
  rights: ['reasoned_refusal'],
  grievance: [],
  erasure: ['failed', 'cancelled'],
  breach: ['not_a_breach'],
  retention_review: ['action_required'],
  register_review: ['action_required'],
};

const MAX_REASON = 1000;

function fail(code: CaseErrorCode, message: string): CaseResult {
  return { ok: false, code, message };
}

function cleanReason(reason: string | undefined): string | null {
  const trimmed = reason?.trim();
  return trimmed ? trimmed.slice(0, MAX_REASON) : null;
}

function isStatusOf(type: CaseType, value: string): value is CaseStatus {
  return (CASE_STATUSES[type] as readonly string[]).includes(value);
}

function guardTransition(
  type: CaseType,
  input: TransitionInput,
  reason: string | null,
): CaseResult | null {
  if (REASON_REQUIRED[type].includes(input.to) && !reason) {
    return fail('reason_required', `A reason is required to move to "${input.to}".`);
  }
  if (
    (type === 'rights' || type === 'grievance') &&
    input.to === 'assigned' &&
    !input.assigneeUserId
  ) {
    return fail('assignee_required', 'An assignee is required to assign the case.');
  }
  if (type === 'erasure') {
    if (input.to === 'approved' && !input.approverUserId) {
      return fail('approver_required', 'Erasure needs an approver before it can be executed.');
    }
    if (input.to === 'blocked_by_hold' && !input.blockingHoldId) {
      return fail('hold_reference_required', 'Name the legal hold that blocks this erasure.');
    }
    if (input.to === 'completed' && !input.confirmationEvidenceId) {
      return fail('evidence_required', 'Deletion evidence is required to complete an erasure.');
    }
  }
  return null;
}

export function applyCaseAction(current: CaseSnapshot, action: CaseAction, now: Date): CaseResult {
  const { type } = current;

  if (action.kind === 'transition') {
    if (!isStatusOf(type, action.to)) {
      return fail('unknown_status', `"${action.to}" is not a status of a ${type} case.`);
    }
    const allowed = TRANSITIONS[type][current.status] ?? [];
    if (!allowed.includes(action.to)) {
      return fail(
        current.status === 'closed' ? 'already_closed' : 'invalid_transition',
        `A ${type} case cannot move from "${current.status}" to "${action.to}".`,
      );
    }
    const reason = cleanReason(action.reason);
    const guard = guardTransition(type, action, reason);
    if (guard) return guard;
    return ok(
      {
        ...current,
        status: action.to,
        assigneeUserId:
          action.to === 'assigned' ? (action.assigneeUserId ?? null) : current.assigneeUserId,
      },
      event('transition', current.status, action.to, action.actorUserId, reason, now),
    );
  }

  if (action.kind === 'reopen') {
    const rule = REOPEN[type];
    if (!rule || !rule.from.includes(current.status)) {
      return fail('not_closed', `A ${type} case in "${current.status}" cannot be reopened.`);
    }
    const reason = cleanReason(action.reason);
    if (!reason) return fail('reason_required', 'A reason is required to reopen a case.');
    return ok(
      { ...current, status: rule.to, reopenCount: current.reopenCount + 1 },
      event('reopen', current.status, rule.to, action.actorUserId, reason, now),
    );
  }

  // escalate: status stays, the level rises, history records who and why.
  if (isTerminal(type, current.status)) {
    return fail('already_closed', 'A closed case cannot be escalated. Reopen it first.');
  }
  const reason = cleanReason(action.reason);
  if (!reason) return fail('reason_required', 'A reason is required to escalate a case.');
  return ok(
    {
      ...current,
      escalationLevel: current.escalationLevel + 1,
      assigneeUserId: action.assigneeUserId ?? current.assigneeUserId,
    },
    event('escalate', current.status, current.status, action.actorUserId, reason, now),
  );
}

function ok(snapshot: CaseSnapshot, e: CaseEventDraft): CaseResult {
  return { ok: true, snapshot, event: e };
}

function event(
  kind: CaseEventDraft['kind'],
  from: CaseStatus,
  to: CaseStatus,
  actorUserId: string,
  reason: string | null,
  occurredAt: Date,
): CaseEventDraft {
  return { kind, fromStatus: from, toStatus: to, actorUserId, reason, occurredAt };
}
