/**
 * Guarded case state machine for rights requests (M15) and grievances (M16). Pure functions: the
 * caller loads a snapshot, calls applyCaseAction, then persists the new snapshot, the event row, the
 * audit event and the outbox event in ONE transaction. Nothing here touches the database or the clock.
 *
 * Design note. The transition design is the SAME as D3's `rights` and `grievance` tables in
 * `packages/governance/src/cases/state-machine.ts` (origin/feature/privacy-ops), mapped onto the
 * Prisma enums that these two modules already own:
 *
 *   received -> identity_pending -> verified -> assigned -> in_progress
 *     -> approved_action | reasoned_refusal -> response -> closed        (rights)
 *   RECEIVED -> IDENTITY_PENDING -> VERIFIED -> ASSIGNED -> IN_PROGRESS
 *     -> ACTION_APPROVED | REFUSED -> RESPONDED -> CLOSED                (this file)
 *
 * Domain packages must not import each other, so this is a copy of the design, not of the code.
 * It should move to a shared package once D1 accepts D3's case-engine proposal.
 *
 * Reopen and escalate keep the history: reopen goes back to IN_PROGRESS and counts; escalate leaves
 * the status alone and sets the escalated flag. These tables are workflow design, not statutory text.
 */

export interface CaseDef<S extends string, A extends string> {
  /** Forward actions: allowed `from` statuses and the resulting status. */
  readonly transitions: Readonly<
    Record<A, { from: readonly S[]; to: S; reasonRequired?: boolean; assignee?: boolean }>
  >;
  /** `assign` while the case is already in one of these statuses changes the assignee only. */
  readonly reassignFrom: readonly S[];
  readonly reopen: { from: readonly S[]; to: S };
  /** Nothing but reopen is possible here, and escalation is refused. */
  readonly terminal: readonly S[];
}

export type RightsStatus =
  | 'RECEIVED'
  | 'IDENTITY_PENDING'
  | 'VERIFIED'
  | 'ASSIGNED'
  | 'IN_PROGRESS'
  | 'ACTION_APPROVED'
  | 'REFUSED'
  | 'RESPONDED'
  | 'CLOSED';
export type RightsAction =
  'verify_identity' | 'assign' | 'start' | 'approve_action' | 'refuse' | 'respond' | 'close';

export const RIGHTS: CaseDef<RightsStatus, RightsAction> = {
  transitions: {
    verify_identity: { from: ['IDENTITY_PENDING'], to: 'VERIFIED' },
    assign: { from: ['VERIFIED'], to: 'ASSIGNED', assignee: true },
    start: { from: ['ASSIGNED'], to: 'IN_PROGRESS' },
    approve_action: { from: ['IN_PROGRESS'], to: 'ACTION_APPROVED' },
    refuse: { from: ['IN_PROGRESS'], to: 'REFUSED', reasonRequired: true },
    respond: { from: ['ACTION_APPROVED', 'REFUSED'], to: 'RESPONDED' },
    close: { from: ['RESPONDED'], to: 'CLOSED' },
  },
  reassignFrom: ['ASSIGNED', 'IN_PROGRESS'],
  reopen: { from: ['CLOSED'], to: 'IN_PROGRESS' },
  terminal: ['CLOSED'],
};

export type GrievanceCaseStatus = 'RECEIVED' | 'ASSIGNED' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED';
export type GrievanceAction = 'assign' | 'start' | 'resolve' | 'close';

/** ESCALATED exists in the database enum but is never entered: escalation sets is_escalated. */
export const GRIEVANCE: CaseDef<GrievanceCaseStatus, GrievanceAction> = {
  transitions: {
    assign: { from: ['RECEIVED'], to: 'ASSIGNED', assignee: true },
    start: { from: ['ASSIGNED'], to: 'IN_PROGRESS' },
    resolve: { from: ['IN_PROGRESS'], to: 'RESOLVED' },
    close: { from: ['RESOLVED'], to: 'CLOSED' },
  },
  reassignFrom: ['ASSIGNED', 'IN_PROGRESS'],
  reopen: { from: ['CLOSED'], to: 'IN_PROGRESS' },
  terminal: ['CLOSED'],
};

export interface CaseSnapshot<S extends string> {
  status: S;
  assigneeUserId: string | null;
  reopenCount: number;
  isEscalated: boolean;
}

export type CaseInput<A extends string> =
  | { action: A; assigneeUserId?: string | null; reason?: string | null }
  | { action: 'reopen' | 'escalate'; reason?: string | null };

export type CaseEventType = 'TRANSITION' | 'REASSIGNED' | 'REOPENED' | 'ESCALATED';

export type CaseResult<S extends string> =
  | {
      ok: true;
      next: CaseSnapshot<S>;
      event: { type: CaseEventType; from: S; to: S; reason: string | null };
    }
  | {
      ok: false;
      code: 'invalid_transition' | 'reason_required' | 'assignee_required' | 'already_escalated';
      status: S;
      message: string;
    };

const MAX_REASON = 2000;
const clean = (v: string | null | undefined) => {
  const t = v?.trim();
  return t ? t.slice(0, MAX_REASON) : null;
};

export function applyCaseAction<S extends string, A extends string>(
  def: CaseDef<S, A>,
  current: CaseSnapshot<S>,
  input: CaseInput<A>,
): CaseResult<S> {
  const { status } = current;
  const bad = (
    code: Extract<CaseResult<S>, { ok: false }>['code'],
    message: string,
  ): CaseResult<S> => ({ ok: false, code, status, message });
  const reason = clean(input.reason);

  if (input.action === 'reopen') {
    if (!def.reopen.from.includes(status)) {
      return bad('invalid_transition', `A case in status ${status} cannot be reopened`);
    }
    if (!reason) return bad('reason_required', 'A reason is required to reopen a case');
    return {
      ok: true,
      next: { ...current, status: def.reopen.to, reopenCount: current.reopenCount + 1 },
      event: { type: 'REOPENED', from: status, to: def.reopen.to, reason },
    };
  }

  if (input.action === 'escalate') {
    if (def.terminal.includes(status)) {
      return bad('invalid_transition', `A case in status ${status} cannot be escalated`);
    }
    if (current.isEscalated) return bad('already_escalated', 'The case is already escalated');
    return {
      ok: true,
      next: { ...current, isEscalated: true },
      event: { type: 'ESCALATED', from: status, to: status, reason },
    };
  }

  const rule = (def.transitions as Record<string, CaseDef<S, A>['transitions'][A] | undefined>)[
    input.action
  ];
  if (!rule) return bad('invalid_transition', `Unknown action ${input.action}`);
  const assigneeUserId = 'assigneeUserId' in input ? (input.assigneeUserId ?? null) : null;

  // Assigning someone else while the case is already being worked is a reassignment: same status.
  if (rule.assignee && def.reassignFrom.includes(status)) {
    if (!assigneeUserId) return bad('assignee_required', 'An assignee is required');
    return {
      ok: true,
      next: { ...current, assigneeUserId },
      event: { type: 'REASSIGNED', from: status, to: status, reason },
    };
  }
  if (!rule.from.includes(status)) {
    return bad('invalid_transition', `Cannot ${input.action} while the case is ${status}`);
  }
  if (rule.assignee && !assigneeUserId) return bad('assignee_required', 'An assignee is required');
  if (rule.reasonRequired && !reason) {
    return bad('reason_required', `A reason is required to ${input.action}`);
  }
  return {
    ok: true,
    next: {
      ...current,
      status: rule.to,
      assigneeUserId: rule.assignee ? assigneeUserId : current.assigneeUserId,
    },
    event: { type: 'TRANSITION', from: status, to: rule.to, reason },
  };
}
