/**
 * Case engine contract (M15/M16 and D3's retention, erasure, breach and register-review cases).
 *
 * D2 builds rights requests and grievances on this contract without importing `packages/governance`:
 * the types below are derived from `docs/openapi.yaml`, and the governance package implements
 * `CaseEnginePort`. Persistence is `cases` / `case_events` (docs/proposals/D3-case-engine-schema.md).
 *
 * Keys are snake_case like every other payload. Workflow states are lower-case strings; the allowed
 * ones depend on the case type (`CASE_STATUSES`) and the database checks them too.
 */
import type { components } from './generated/openapi.js';

type S = components['schemas'];

export type CaseType = S['CaseType'];
/** The types `POST /cases` accepts. Rights and grievance cases are opened by D2's own endpoints. */
export type CaseCreatableType = S['CaseCreatableType'];
export type CaseEventKind = S['CaseEventKind'];
export type CaseView = S['Case'];
export type CaseEventView = S['CaseEvent'];

export const CASE_TYPES = [
  'retention_review',
  'erasure',
  'breach',
  'rights',
  'grievance',
  'register_review',
] as const satisfies readonly CaseType[];

export const CASE_CREATABLE_TYPES = [
  'retention_review',
  'erasure',
  'breach',
  'register_review',
] as const satisfies readonly CaseCreatableType[];

/** Workflow states per case type. A test checks these against the engine and the migration. */
export const CASE_STATUSES = {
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
  grievance: ['received', 'assigned', 'in_progress', 'resolved', 'closed'],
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
  breach: [
    'reported',
    'triage',
    'confirmed_breach',
    'not_a_breach',
    'contained',
    'notifying',
    'closed',
  ],
  retention_review: ['open', 'in_review', 'action_required', 'approved', 'closed'],
  register_review: ['open', 'in_review', 'action_required', 'approved', 'closed'],
} as const satisfies Record<CaseType, readonly string[]>;

/**
 * Open a case. Unlike `POST /cases` (D3 types only), the service-level call accepts every type so a
 * module that owns the originating record (D2: privacy request, grievance) can open its case.
 * `title` is a short label and must not contain personal data.
 */
export interface CaseCreateInput {
  case_type: CaseType;
  title: string;
  assignee_user_id?: string | null;
  /** From the GRC-approved catalogue. Never a hard-coded statutory period. */
  due_at?: string | null;
  /** Originating record, e.g. `privacy_request`, `retention_rule`, `incident`. */
  source_type?: string | null;
  source_id?: string | null;
}

/** Move a case to another state. The guards decide whether the supplied facts are enough. */
export type CaseTransitionInput = S['CaseTransition'];
/** Reopen a closed case, or escalate an open one. A reason is required for both. */
export type CaseReasonInput = S['CaseReason'];

/** Who acts. Taken from the authenticated session by the caller, never from a request body. */
export interface CaseActor {
  userId: string;
}

/**
 * What a case engine implementation offers. `Scope` is the caller's tenant-bound database handle
 * (D1's tenant context); it is generic so this package does not depend on the database package. Every
 * method runs inside that tenant only: a case id from another tenant is "not found".
 * Illegal moves fail with a `GovernanceError`-style error of code `invalid_transition` (HTTP 409).
 */
export interface CaseEnginePort<Scope = unknown> {
  create(scope: Scope, actor: CaseActor, input: CaseCreateInput): Promise<CaseView>;
  get(scope: Scope, caseId: string): Promise<CaseView>;
  history(scope: Scope, caseId: string): Promise<CaseEventView[]>;
  transition(
    scope: Scope,
    actor: CaseActor,
    caseId: string,
    input: CaseTransitionInput,
  ): Promise<CaseView>;
  reopen(scope: Scope, actor: CaseActor, caseId: string, input: CaseReasonInput): Promise<CaseView>;
  escalate(
    scope: Scope,
    actor: CaseActor,
    caseId: string,
    input: CaseReasonInput,
  ): Promise<CaseView>;
}
