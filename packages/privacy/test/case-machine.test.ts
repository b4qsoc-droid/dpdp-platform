/** The pure case state machine (M15 rights, M16 grievances) and the SLA helpers. No database. */
import { describe, expect, it } from 'vitest';
import {
  applyCaseAction,
  GRIEVANCE,
  RIGHTS,
  type CaseSnapshot,
  type GrievanceCaseStatus,
  type RightsStatus,
} from '../src/case-machine.js';
import { GRIEVANCE_SLA_MAX_DAYS, isOverdue, validGrievanceSla } from '../src/case-support.js';

const snap = <S extends string>(
  status: S,
  over: Partial<CaseSnapshot<S>> = {},
): CaseSnapshot<S> => ({
  status,
  assigneeUserId: null,
  reopenCount: 0,
  isEscalated: false,
  ...over,
});
const U = '0190a000-0000-7000-8000-000000000001';

describe('rights transitions follow D3 case-engine design (mapped onto PrivacyRequestStatus)', () => {
  // D3 (packages/governance/src/cases/state-machine.ts, origin/feature/privacy-ops), upper-cased:
  // received -> identity_pending -> verified -> assigned -> in_progress
  //   -> approved_action | reasoned_refusal -> response -> closed
  const chain: [RightsStatus, string, RightsStatus, object?][] = [
    ['IDENTITY_PENDING', 'verify_identity', 'VERIFIED'],
    ['VERIFIED', 'assign', 'ASSIGNED', { assigneeUserId: U }],
    ['ASSIGNED', 'start', 'IN_PROGRESS'],
    ['IN_PROGRESS', 'approve_action', 'ACTION_APPROVED'],
    ['IN_PROGRESS', 'refuse', 'REFUSED', { reason: 'long enough reason text' }],
    ['ACTION_APPROVED', 'respond', 'RESPONDED'],
    ['REFUSED', 'respond', 'RESPONDED'],
    ['RESPONDED', 'close', 'CLOSED'],
  ];
  it.each(chain)('%s --%s--> %s', (from, action, to, extra) => {
    const r = applyCaseAction(RIGHTS, snap(from), { action, ...extra } as never);
    expect(r).toMatchObject({
      ok: true,
      next: { status: to },
      event: { type: 'TRANSITION', from, to },
    });
  });

  it('refuses every other action from every status', () => {
    const statuses: RightsStatus[] = [
      'RECEIVED',
      'IDENTITY_PENDING',
      'VERIFIED',
      'ASSIGNED',
      'IN_PROGRESS',
      'ACTION_APPROVED',
      'REFUSED',
      'RESPONDED',
      'CLOSED',
    ];
    const allowed = new Set(chain.map(([f, a]) => `${f}:${a}`));
    for (const status of statuses) {
      for (const action of Object.keys(RIGHTS.transitions)) {
        if (allowed.has(`${status}:${action}`)) continue;
        // Reassigning while the case is being worked is the one extra, and keeps the status.
        const reassign = action === 'assign' && RIGHTS.reassignFrom.includes(status);
        const r = applyCaseAction(RIGHTS, snap(status), {
          action,
          assigneeUserId: U,
          reason: 'long enough reason text',
        } as never);
        expect(r.ok, `${status}:${action}`).toBe(reassign);
        if (!r.ok) expect(r).toMatchObject({ code: 'invalid_transition', status });
      }
    }
  });

  it('requires an assignee to assign and a reason to refuse or reopen', () => {
    expect(applyCaseAction(RIGHTS, snap('VERIFIED'), { action: 'assign' })).toMatchObject({
      ok: false,
      code: 'assignee_required',
    });
    for (const reason of [undefined, '', '   ']) {
      expect(
        applyCaseAction(RIGHTS, snap('IN_PROGRESS'), { action: 'refuse', reason }),
      ).toMatchObject({
        ok: false,
        code: 'reason_required',
      });
      expect(applyCaseAction(RIGHTS, snap('CLOSED'), { action: 'reopen', reason })).toMatchObject({
        ok: false,
        code: 'reason_required',
      });
    }
  });

  it('reassigns without changing the status, reopens to IN_PROGRESS and counts, escalates once', () => {
    const re = applyCaseAction(RIGHTS, snap('IN_PROGRESS', { assigneeUserId: 'a' }), {
      action: 'assign',
      assigneeUserId: U,
    });
    expect(re).toMatchObject({
      ok: true,
      next: { status: 'IN_PROGRESS', assigneeUserId: U },
      event: { type: 'REASSIGNED' },
    });
    const reopened = applyCaseAction(RIGHTS, snap('CLOSED', { reopenCount: 2 }), {
      action: 'reopen',
      reason: 'new evidence',
    });
    expect(reopened).toMatchObject({
      ok: true,
      next: { status: 'IN_PROGRESS', reopenCount: 3 },
      event: { type: 'REOPENED', from: 'CLOSED', to: 'IN_PROGRESS', reason: 'new evidence' },
    });
    const esc = applyCaseAction(RIGHTS, snap('ASSIGNED'), { action: 'escalate' });
    expect(esc).toMatchObject({
      ok: true,
      next: { status: 'ASSIGNED', isEscalated: true },
      event: { type: 'ESCALATED', from: 'ASSIGNED', to: 'ASSIGNED' },
    });
    expect(
      applyCaseAction(RIGHTS, snap('ASSIGNED', { isEscalated: true }), { action: 'escalate' }),
    ).toMatchObject({
      ok: false,
      code: 'already_escalated',
    });
    expect(applyCaseAction(RIGHTS, snap('CLOSED'), { action: 'escalate' })).toMatchObject({
      ok: false,
      code: 'invalid_transition',
    });
    expect(
      applyCaseAction(RIGHTS, snap('RESPONDED'), { action: 'reopen', reason: 'x' }),
    ).toMatchObject({
      ok: false,
      code: 'invalid_transition',
    });
  });

  it('does not mutate the snapshot it is given', () => {
    const s = snap('IN_PROGRESS');
    applyCaseAction(RIGHTS, s, { action: 'approve_action' });
    expect(s).toEqual(snap('IN_PROGRESS'));
  });
});

describe('grievance transitions', () => {
  it('received -> assigned -> in_progress -> resolved -> closed, then reopen', () => {
    let s = snap<GrievanceCaseStatus>('RECEIVED');
    const steps = [
      { action: 'assign', assigneeUserId: U },
      { action: 'start' },
      { action: 'resolve' },
      { action: 'close' },
      { action: 'reopen', reason: 'not resolved' },
    ] as const;
    const seen: string[] = [];
    for (const step of steps) {
      const r = applyCaseAction(GRIEVANCE, s, step);
      if (!r.ok) throw new Error(r.message);
      s = r.next;
      seen.push(s.status);
    }
    expect(seen).toEqual(['ASSIGNED', 'IN_PROGRESS', 'RESOLVED', 'CLOSED', 'IN_PROGRESS']);
  });

  it('refuses skipping steps', () => {
    for (const action of ['start', 'resolve', 'close'] as const) {
      expect(applyCaseAction(GRIEVANCE, snap('RECEIVED'), { action })).toMatchObject({
        ok: false,
        code: 'invalid_transition',
      });
    }
    expect(applyCaseAction(GRIEVANCE, snap('RESOLVED'), { action: 'start' }).ok).toBe(false);
  });
});

describe('SLA helpers', () => {
  it('accepts a grievance period of 1 to 90 whole days only', () => {
    expect(GRIEVANCE_SLA_MAX_DAYS).toBe(90);
    for (const d of [1, 30, 90]) expect(validGrievanceSla(d)).toBe(true);
    for (const d of [0, -1, 91, 365, 1.5, Number.NaN, null, undefined]) {
      expect(validGrievanceSla(d as number)).toBe(false);
    }
  });

  it('is overdue only with a due date in the past and an unanswered status', () => {
    const now = new Date('2027-01-10T00:00:00Z');
    const past = new Date('2027-01-09T00:00:00Z');
    const future = new Date('2027-01-11T00:00:00Z');
    expect(isOverdue(null, 'ASSIGNED', ['CLOSED'], now)).toBe(false);
    expect(isOverdue(future, 'ASSIGNED', ['CLOSED'], now)).toBe(false);
    expect(isOverdue(past, 'ASSIGNED', ['CLOSED'], now)).toBe(true);
    expect(isOverdue(past, 'CLOSED', ['CLOSED'], now)).toBe(false);
  });
});
