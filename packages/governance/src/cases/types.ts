/**
 * Case engine types. Pure data: no database, no I/O. A case is a unit of work with a guarded
 * state machine, an append-only history, an owner and a due date. The persistence mapping is
 * proposed in docs/proposals/D3-case-engine-schema.md and is not applied yet.
 */

export const CASE_TYPES = [
  'retention_review',
  'erasure',
  'breach',
  'rights',
  'grievance',
  'register_review',
] as const;
export type CaseType = (typeof CASE_TYPES)[number];

/** Workflow states per case type. They mirror the existing enums where one exists. */
export const CASE_STATUSES = {
  // privacy_requests (D2): RECEIVED ... CLOSED
  rights: [
    'received',
    'identity_pending',
    'verified',
    'assigned',
    'in_progress',
    'approved_action',
    'reasoned_refusal',
    'response',
    'closed',
  ],
  // grievances (D2)
  grievance: ['received', 'assigned', 'in_progress', 'resolved', 'closed'],
  // deletion_tasks (D3), DeletionTaskStatus
  erasure: [
    'pending_review',
    'blocked_by_hold',
    'awaiting_advance_notice',
    'approved',
    'in_progress',
    'completed',
    'failed',
    'cancelled',
  ],
  // incidents (D3), IncidentStatus
  breach: [
    'reported',
    'triage',
    'confirmed_breach',
    'not_a_breach',
    'contained',
    'notifying',
    'closed',
  ],
  // new, generic review workflows (proposal)
  retention_review: ['open', 'in_review', 'action_required', 'approved', 'closed'],
  register_review: ['open', 'in_review', 'action_required', 'approved', 'closed'],
} as const satisfies Record<CaseType, readonly string[]>;

export type CaseStatusOf<T extends CaseType> = (typeof CASE_STATUSES)[T][number];
export type CaseStatus = CaseStatusOf<CaseType>;

export interface CaseSnapshot {
  type: CaseType;
  status: CaseStatus;
  /** Number of times the case was reopened after closing. */
  reopenCount: number;
  /** 0 = not escalated. Each escalation raises it by one. */
  escalationLevel: number;
  assigneeUserId: string | null;
  dueAt: Date | null;
}

export type CaseEventKind = 'created' | 'transition' | 'reopen' | 'escalate';

/** One row of the append-only history (case_events). `reason` is a note, never personal data. */
export interface CaseEventDraft {
  kind: CaseEventKind;
  fromStatus: CaseStatus | null;
  toStatus: CaseStatus;
  actorUserId: string;
  reason: string | null;
  occurredAt: Date;
}

/** Facts the caller supplies for a transition. The guards decide whether they are enough. */
export interface TransitionInput {
  to: CaseStatus;
  actorUserId: string;
  reason?: string;
  assigneeUserId?: string;
  /** Approver of an erasure task. */
  approverUserId?: string;
  /** Erasure completion: legal hold that blocks the task. */
  blockingHoldId?: string;
  /** Erasure completion: deletion evidence reference (scope, operator, time, confirmation). */
  confirmationEvidenceId?: string;
}

export type CaseAction =
  | ({ kind: 'transition' } & TransitionInput)
  | { kind: 'reopen'; actorUserId: string; reason: string }
  | { kind: 'escalate'; actorUserId: string; reason: string; assigneeUserId?: string };

export type CaseErrorCode =
  | 'invalid_transition'
  | 'unknown_status'
  | 'reason_required'
  | 'assignee_required'
  | 'approver_required'
  | 'hold_reference_required'
  | 'evidence_required'
  | 'not_closed'
  | 'already_closed';

export type CaseResult =
  | { ok: true; snapshot: CaseSnapshot; event: CaseEventDraft }
  | { ok: false; code: CaseErrorCode; message: string };
