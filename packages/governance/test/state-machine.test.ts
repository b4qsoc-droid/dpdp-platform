import { describe, expect, it } from 'vitest';
import {
  CASE_STATUSES,
  CASE_TYPES,
  REOPEN,
  TRANSITIONS,
  applyCaseAction,
  isTerminal,
  type CaseAction,
  type CaseSnapshot,
  type CaseStatus,
  type CaseType,
} from '../src/index.js';

const ACTOR = '00000000-0000-7000-8000-000000000001';
const OTHER = '00000000-0000-7000-8000-000000000002';
const NOW = new Date('2027-01-05T10:00:00.000Z');

function snap(type: CaseType, status: CaseStatus, extra: Partial<CaseSnapshot> = {}): CaseSnapshot {
  return {
    type,
    status,
    reopenCount: 0,
    escalationLevel: 0,
    assigneeUserId: null,
    dueAt: null,
    ...extra,
  };
}

function step(s: CaseSnapshot, action: CaseAction) {
  const r = applyCaseAction(s, action, NOW);
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
  return r;
}

describe('transition tables', () => {
  it('only mention statuses that exist for the case type', () => {
    for (const type of CASE_TYPES) {
      const known = new Set<string>(CASE_STATUSES[type]);
      for (const [from, targets] of Object.entries(TRANSITIONS[type])) {
        expect(known.has(from), `${type}.${from}`).toBe(true);
        for (const to of targets) expect(known.has(to), `${type}: ${from} -> ${to}`).toBe(true);
      }
      for (const status of CASE_STATUSES[type]) {
        expect(TRANSITIONS[type][status], `${type}.${status} has a row`).toBeDefined();
      }
    }
  });

  it('reopen rules point at real statuses', () => {
    for (const type of CASE_TYPES) {
      const rule = REOPEN[type];
      if (!rule) continue;
      expect(CASE_STATUSES[type] as readonly string[]).toContain(rule.to);
      for (const from of rule.from)
        expect(CASE_STATUSES[type] as readonly string[]).toContain(from);
    }
  });
});

describe('rights case', () => {
  it('walks received to closed through approved_action', () => {
    let s = snap('rights', 'received');
    s = step(s, { kind: 'transition', to: 'identity_pending', actorUserId: ACTOR }).snapshot;
    s = step(s, { kind: 'transition', to: 'verified', actorUserId: ACTOR }).snapshot;
    const assigned = step(s, {
      kind: 'transition',
      to: 'assigned',
      actorUserId: ACTOR,
      assigneeUserId: OTHER,
    });
    expect(assigned.snapshot.assigneeUserId).toBe(OTHER);
    s = step(assigned.snapshot, {
      kind: 'transition',
      to: 'in_progress',
      actorUserId: OTHER,
    }).snapshot;
    s = step(s, { kind: 'transition', to: 'approved_action', actorUserId: OTHER }).snapshot;
    s = step(s, { kind: 'transition', to: 'response', actorUserId: OTHER }).snapshot;
    const closed = step(s, { kind: 'transition', to: 'closed', actorUserId: OTHER });
    expect(closed.snapshot.status).toBe('closed');
    expect(closed.event).toMatchObject({
      kind: 'transition',
      fromStatus: 'response',
      toStatus: 'closed',
    });
  });

  it('refuses to skip identity verification', () => {
    const r = applyCaseAction(
      snap('rights', 'received'),
      { kind: 'transition', to: 'assigned', actorUserId: ACTOR, assigneeUserId: OTHER },
      NOW,
    );
    expect(r).toMatchObject({ ok: false, code: 'invalid_transition' });
  });

  it('refuses to assign without an assignee', () => {
    const r = applyCaseAction(
      snap('rights', 'verified'),
      { kind: 'transition', to: 'assigned', actorUserId: ACTOR },
      NOW,
    );
    expect(r).toMatchObject({ ok: false, code: 'assignee_required' });
  });

  it('needs a reason for a refusal, and a blank reason does not count', () => {
    const base = snap('rights', 'in_progress');
    for (const reason of [undefined, '', '   ']) {
      expect(
        applyCaseAction(
          base,
          { kind: 'transition', to: 'reasoned_refusal', actorUserId: ACTOR, reason },
          NOW,
        ),
      ).toMatchObject({ ok: false, code: 'reason_required' });
    }
    const ok = step(base, {
      kind: 'transition',
      to: 'reasoned_refusal',
      actorUserId: ACTOR,
      reason: 'Request outside the scope of the Act.',
    });
    expect(ok.event.reason).toBe('Request outside the scope of the Act.');
  });

  it('rejects statuses of another case type', () => {
    const r = applyCaseAction(
      snap('rights', 'received'),
      { kind: 'transition', to: 'completed', actorUserId: ACTOR },
      NOW,
    );
    expect(r).toMatchObject({ ok: false, code: 'unknown_status' });
  });

  it('does not mutate the snapshot it was given', () => {
    const s = snap('rights', 'received');
    const copy = { ...s };
    step(s, { kind: 'transition', to: 'identity_pending', actorUserId: ACTOR });
    expect(s).toEqual(copy);
  });
});

describe('reopen and escalate keep history', () => {
  it('reopens a closed case with a reason and counts it', () => {
    const r = step(snap('rights', 'closed'), {
      kind: 'reopen',
      actorUserId: ACTOR,
      reason: 'New information received.',
    });
    expect(r.snapshot).toMatchObject({ status: 'in_progress', reopenCount: 1 });
    expect(r.event).toMatchObject({
      kind: 'reopen',
      fromStatus: 'closed',
      toStatus: 'in_progress',
    });
  });

  it('refuses reopen without a reason or from a non-closed state', () => {
    expect(
      applyCaseAction(
        snap('rights', 'closed'),
        { kind: 'reopen', actorUserId: ACTOR, reason: ' ' },
        NOW,
      ),
    ).toMatchObject({ ok: false, code: 'reason_required' });
    expect(
      applyCaseAction(
        snap('rights', 'in_progress'),
        { kind: 'reopen', actorUserId: ACTOR, reason: 'x' },
        NOW,
      ),
    ).toMatchObject({ ok: false, code: 'not_closed' });
  });

  it('counts repeated reopens', () => {
    let s = snap('grievance', 'closed', { reopenCount: 1 });
    s = step(s, { kind: 'reopen', actorUserId: ACTOR, reason: 'Again.' }).snapshot;
    expect(s.reopenCount).toBe(2);
  });

  it('escalates without changing status, and records who and why', () => {
    const r = step(snap('grievance', 'in_progress', { assigneeUserId: ACTOR }), {
      kind: 'escalate',
      actorUserId: ACTOR,
      reason: 'Deadline at risk.',
      assigneeUserId: OTHER,
    });
    expect(r.snapshot).toMatchObject({
      status: 'in_progress',
      escalationLevel: 1,
      assigneeUserId: OTHER,
    });
    expect(r.event).toMatchObject({
      kind: 'escalate',
      fromStatus: 'in_progress',
      toStatus: 'in_progress',
    });
  });

  it('does not escalate a closed case or without a reason', () => {
    expect(
      applyCaseAction(
        snap('grievance', 'closed'),
        { kind: 'escalate', actorUserId: ACTOR, reason: 'x' },
        NOW,
      ),
    ).toMatchObject({ ok: false, code: 'already_closed' });
    expect(
      applyCaseAction(
        snap('grievance', 'in_progress'),
        { kind: 'escalate', actorUserId: ACTOR, reason: '' },
        NOW,
      ),
    ).toMatchObject({ ok: false, code: 'reason_required' });
  });
});

describe('erasure case', () => {
  it('cannot be approved without an approver', () => {
    expect(
      applyCaseAction(
        snap('erasure', 'pending_review'),
        { kind: 'transition', to: 'approved', actorUserId: ACTOR },
        NOW,
      ),
    ).toMatchObject({ ok: false, code: 'approver_required' });
  });

  it('is blocked by a legal hold and cannot be approved straight from the block', () => {
    expect(
      applyCaseAction(
        snap('erasure', 'pending_review'),
        { kind: 'transition', to: 'blocked_by_hold', actorUserId: ACTOR },
        NOW,
      ),
    ).toMatchObject({ ok: false, code: 'hold_reference_required' });
    const blocked = step(snap('erasure', 'pending_review'), {
      kind: 'transition',
      to: 'blocked_by_hold',
      actorUserId: ACTOR,
      blockingHoldId: '00000000-0000-7000-8000-0000000000aa',
    });
    expect(blocked.snapshot.status).toBe('blocked_by_hold');
    expect(
      applyCaseAction(
        blocked.snapshot,
        { kind: 'transition', to: 'approved', actorUserId: ACTOR, approverUserId: OTHER },
        NOW,
      ),
    ).toMatchObject({ ok: false, code: 'invalid_transition' });
    // After the hold is released the task goes back to review, then can be approved.
    const back = step(blocked.snapshot, {
      kind: 'transition',
      to: 'pending_review',
      actorUserId: ACTOR,
    });
    const approved = step(back.snapshot, {
      kind: 'transition',
      to: 'approved',
      actorUserId: ACTOR,
      approverUserId: OTHER,
    });
    expect(approved.snapshot.status).toBe('approved');
  });

  it('needs deletion evidence to complete, and cannot skip approval', () => {
    expect(
      applyCaseAction(
        snap('erasure', 'pending_review'),
        { kind: 'transition', to: 'in_progress', actorUserId: ACTOR },
        NOW,
      ),
    ).toMatchObject({ ok: false, code: 'invalid_transition' });
    expect(
      applyCaseAction(
        snap('erasure', 'in_progress'),
        { kind: 'transition', to: 'completed', actorUserId: ACTOR },
        NOW,
      ),
    ).toMatchObject({ ok: false, code: 'evidence_required' });
    const done = step(snap('erasure', 'in_progress'), {
      kind: 'transition',
      to: 'completed',
      actorUserId: ACTOR,
      confirmationEvidenceId: '00000000-0000-7000-8000-0000000000bb',
    });
    expect(done.snapshot.status).toBe('completed');
    expect(isTerminal('erasure', 'completed')).toBe(true);
  });

  it('needs a reason to fail or cancel, and a completed erasure cannot be reopened', () => {
    expect(
      applyCaseAction(
        snap('erasure', 'in_progress'),
        { kind: 'transition', to: 'failed', actorUserId: ACTOR },
        NOW,
      ),
    ).toMatchObject({ ok: false, code: 'reason_required' });
    expect(
      applyCaseAction(
        snap('erasure', 'completed'),
        { kind: 'reopen', actorUserId: ACTOR, reason: 'x' },
        NOW,
      ),
    ).toMatchObject({ ok: false, code: 'not_closed' });
    expect(
      step(snap('erasure', 'failed'), { kind: 'reopen', actorUserId: ACTOR, reason: 'Retry.' })
        .snapshot.status,
    ).toBe('pending_review');
  });
});

describe('breach and review cases', () => {
  it('breach: not_a_breach needs a reason, confirmed breach goes through containment and notification', () => {
    expect(
      applyCaseAction(
        snap('breach', 'triage'),
        { kind: 'transition', to: 'not_a_breach', actorUserId: ACTOR },
        NOW,
      ),
    ).toMatchObject({ ok: false, code: 'reason_required' });
    let s = snap('breach', 'triage');
    s = step(s, { kind: 'transition', to: 'confirmed_breach', actorUserId: ACTOR }).snapshot;
    expect(
      applyCaseAction(s, { kind: 'transition', to: 'closed', actorUserId: ACTOR }, NOW),
    ).toMatchObject({ ok: false, code: 'invalid_transition' });
    s = step(s, { kind: 'transition', to: 'contained', actorUserId: ACTOR }).snapshot;
    s = step(s, { kind: 'transition', to: 'notifying', actorUserId: ACTOR }).snapshot;
    s = step(s, { kind: 'transition', to: 'closed', actorUserId: ACTOR }).snapshot;
    expect(s.status).toBe('closed');
  });

  it('review cases: action_required needs a reason and loops back to review', () => {
    for (const type of ['retention_review', 'register_review'] as const) {
      let s = snap(type, 'open');
      s = step(s, { kind: 'transition', to: 'in_review', actorUserId: ACTOR }).snapshot;
      expect(
        applyCaseAction(s, { kind: 'transition', to: 'action_required', actorUserId: ACTOR }, NOW),
      ).toMatchObject({ ok: false, code: 'reason_required' });
      s = step(s, {
        kind: 'transition',
        to: 'action_required',
        actorUserId: ACTOR,
        reason: 'Owner to update.',
      }).snapshot;
      s = step(s, { kind: 'transition', to: 'in_review', actorUserId: ACTOR }).snapshot;
      s = step(s, { kind: 'transition', to: 'approved', actorUserId: ACTOR }).snapshot;
      s = step(s, { kind: 'transition', to: 'closed', actorUserId: ACTOR }).snapshot;
      expect(s.status).toBe('closed');
    }
  });

  it('a closed case offers no forward transition', () => {
    expect(
      applyCaseAction(
        snap('grievance', 'closed'),
        { kind: 'transition', to: 'in_progress', actorUserId: ACTOR },
        NOW,
      ),
    ).toMatchObject({ ok: false, code: 'already_closed' });
  });
});
