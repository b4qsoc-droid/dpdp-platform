import { describe, expect, it } from 'vitest';
import {
  deriveApplicability,
  evalRule,
  jsonEqual,
  ruleQuestionKeys,
  type JsonValue,
} from '../src/applicability.js';
import { CatalogueFormatError, parseCatalogueText, validateCatalogue } from '../src/format.js';
import { InMemoryEvidencePort } from '../src/evidence.js';
import { READINESS_LABEL, computeReadiness, type ReadinessControl } from '../src/readiness.js';
import {
  CONTROL_STATUSES,
  CONTROL_TRANSITIONS,
  canTransition,
  effectiveStatus,
} from '../src/state-machine.js';
import { syntheticCatalogue } from './fixtures.js';

const answers = (o: Record<string, unknown>) =>
  new Map(Object.entries(o) as Array<[string, JsonValue]>);

describe('applicability rules (three-valued)', () => {
  const q1 = { all_of: [{ question: 'TEST-Q-1', equals: true }] };

  it('no rule means applicable', () => {
    expect(deriveApplicability(null, answers({}))).toBe('APPLICABLE');
  });
  it('an unanswered question is UNDETERMINED, never not applicable', () => {
    expect(deriveApplicability(q1, answers({}))).toBe('UNDETERMINED');
    expect(deriveApplicability(q1, answers({ 'TEST-Q-2': false }))).toBe('UNDETERMINED');
  });
  it('yes applies, no proposes not-applicable', () => {
    expect(deriveApplicability(q1, answers({ 'TEST-Q-1': true }))).toBe('APPLICABLE');
    expect(deriveApplicability(q1, answers({ 'TEST-Q-1': false }))).toBe('NOT_APPLICABLE_PROPOSED');
  });
  it('all_of: one false decides even if another answer is missing', () => {
    const rule = {
      all_of: [
        { question: 'TEST-Q-1', equals: true },
        { question: 'TEST-Q-2', equals: true },
      ],
    };
    expect(evalRule(rule, answers({ 'TEST-Q-1': false }))).toBe('false');
    expect(evalRule(rule, answers({ 'TEST-Q-1': true }))).toBe('unknown');
    expect(evalRule(rule, answers({ 'TEST-Q-1': true, 'TEST-Q-2': true }))).toBe('true');
  });
  it('any_of: one true decides even if another answer is missing', () => {
    const rule = {
      any_of: [
        { question: 'TEST-Q-1', equals: true },
        { question: 'TEST-Q-2', equals: true },
      ],
    };
    expect(evalRule(rule, answers({ 'TEST-Q-1': true }))).toBe('true');
    expect(evalRule(rule, answers({ 'TEST-Q-1': false }))).toBe('unknown');
    expect(evalRule(rule, answers({ 'TEST-Q-1': false, 'TEST-Q-2': false }))).toBe('false');
  });
  it('in and includes', () => {
    expect(evalRule({ all_of: [{ question: 'a', in: ['x', 'y'] }] }, answers({ a: 'y' }))).toBe(
      'true',
    );
    expect(evalRule({ all_of: [{ question: 'a', in: ['x'] }] }, answers({ a: 'z' }))).toBe('false');
    expect(
      evalRule({ all_of: [{ question: 'a', includes: 'x' }] }, answers({ a: ['x', 'y'] })),
    ).toBe('true');
    expect(evalRule({ all_of: [{ question: 'a', includes: 'q' }] }, answers({ a: ['x'] }))).toBe(
      'false',
    );
  });
  it('reports the question keys a rule reads', () => {
    expect(
      ruleQuestionKeys({
        all_of: [{ question: 'a', equals: 1 }],
        any_of: [
          { question: 'a', equals: 2 },
          { question: 'b', equals: 3 },
        ],
      }).sort(),
    ).toEqual(['a', 'b']);
    expect(ruleQuestionKeys(null)).toEqual([]);
  });
  it('compares JSON structurally', () => {
    expect(jsonEqual(['a', { b: 1 }], ['a', { b: 1 }])).toBe(true);
    expect(jsonEqual(['a'], ['a', 'b'])).toBe(false);
    expect(jsonEqual(1, '1')).toBe(false);
  });
});

describe('control state machine', () => {
  it('follows the blueprint order', () => {
    expect(canTransition('UNKNOWN', 'GAP')).toBe(true);
    expect(canTransition('GAP', 'IN_REVIEW')).toBe(true);
    expect(canTransition('IN_REVIEW', 'VERIFIED')).toBe(true);
    expect(canTransition('IN_REVIEW', 'FAILED')).toBe(true);
    expect(canTransition('VERIFIED', 'EXPIRED')).toBe(true);
  });
  it('never skips review into VERIFIED, and never returns to UNKNOWN', () => {
    for (const from of CONTROL_STATUSES) {
      expect(canTransition(from, 'UNKNOWN'), `${from} -> UNKNOWN`).toBe(false);
      if (from !== 'IN_REVIEW')
        expect(canTransition(from, 'VERIFIED'), `${from} -> VERIFIED`).toBe(false);
      expect(canTransition(from, from)).toBe(false);
    }
  });
  it('lists a target for every status', () => {
    expect(Object.keys(CONTROL_TRANSITIONS).sort()).toEqual([...CONTROL_STATUSES].sort());
  });
  it('a VERIFIED control past its expiry reads EXPIRED', () => {
    const now = new Date('2030-01-01T00:00:00Z');
    expect(
      effectiveStatus({ status: 'VERIFIED', expiresAt: new Date('2029-12-31T00:00:00Z') }, now),
    ).toBe('EXPIRED');
    expect(
      effectiveStatus({ status: 'VERIFIED', expiresAt: new Date('2030-01-02T00:00:00Z') }, now),
    ).toBe('VERIFIED');
    expect(effectiveStatus({ status: 'VERIFIED', expiresAt: null }, now)).toBe('VERIFIED');
    expect(effectiveStatus({ status: 'GAP', expiresAt: new Date('2000-01-01') }, now)).toBe('GAP');
  });
});

describe('readiness (T10)', () => {
  const now = new Date('2030-06-01T00:00:00Z');
  let n = 0;
  const control = (o: Partial<ReadinessControl> = {}): ReadinessControl => ({
    id: `00000000-0000-7000-8000-${String(++n).padStart(12, '0')}`,
    code: `TEST-CTL-${n}`,
    isMandatory: true,
    category: 'TEST-CAT-A',
    rule6Clause: null,
    applicability: 'APPLICABLE',
    status: 'UNKNOWN',
    expiresAt: null,
    futureEffectiveAt: null,
    ...o,
  });
  const run = (controls: ReadinessControl[], unanswered = 0) =>
    computeReadiness({ controls, unansweredQuestions: unanswered, now });

  it('score = verified applicable / all applicable', () => {
    const r = run([
      control({ status: 'VERIFIED' }),
      control({ status: 'VERIFIED', isMandatory: false }),
      control({ status: 'GAP', isMandatory: false }),
      control({ status: 'IN_REVIEW', isMandatory: false }),
    ]);
    expect(r.applicableCount).toBe(4);
    expect(r.verifiedCount).toBe(2);
    expect(r.scorePercent).toBe(50);
  });
  it('UNKNOWN counts in the denominator', () => {
    expect(
      run([control({ status: 'VERIFIED' }), control({ status: 'UNKNOWN', isMandatory: false })])
        .scorePercent,
    ).toBe(50);
  });
  it('rounds to two decimals', () => {
    const r = run([
      control({ status: 'VERIFIED', isMandatory: false }),
      control({ isMandatory: false }),
      control({ isMandatory: false }),
    ]);
    expect(r.scorePercent).toBe(33.33);
  });
  it('an open mandatory control blocks "ready", whatever its state', () => {
    for (const status of ['UNKNOWN', 'GAP', 'PARTIAL', 'IN_REVIEW', 'FAILED', 'EXPIRED'] as const) {
      const r = run([control({ status: 'VERIFIED' }), control({ status })]);
      expect(r.ready, status).toBe(false);
      expect(r.openMandatoryCount, status).toBe(1);
      expect(r.blockers[0]).toMatchObject({ kind: 'MANDATORY_CONTROL_OPEN', reason: status });
    }
  });
  it('a failed, unknown or expired mandatory control blocks even at a high score', () => {
    const verified = Array.from({ length: 9 }, () => control({ status: 'VERIFIED' }));
    expect(run([...verified, control({ status: 'FAILED' })]).scorePercent).toBe(90);
    expect(run([...verified, control({ status: 'FAILED' })]).ready).toBe(false);
    expect(run([...verified, control({ status: 'UNKNOWN' })]).ready).toBe(false);
    expect(
      run([
        ...verified,
        control({ status: 'VERIFIED', expiresAt: new Date('2030-05-31T00:00:00Z') }),
      ]).ready,
    ).toBe(false);
    expect(run(verified).ready).toBe(true);
  });
  it('a verified control past its expiry is not verified', () => {
    const r = run([control({ status: 'VERIFIED', expiresAt: new Date('2030-05-31T00:00:00Z') })]);
    expect(r.verifiedCount).toBe(0);
    expect(r.byStatus.EXPIRED).toBe(1);
    expect(r.limitations.map((l) => l.code)).toContain('EXPIRED_CONTROLS');
  });
  it('only an APPROVED not-applicable control is excluded', () => {
    const r = run([
      control({ status: 'VERIFIED' }),
      control({ applicability: 'NOT_APPLICABLE_APPROVED' }),
      control({ applicability: 'NOT_APPLICABLE_PROPOSED', isMandatory: false }),
    ]);
    expect(r.excludedNaCount).toBe(1);
    expect(r.applicableCount).toBe(2); // the proposed one still counts
    expect(r.scorePercent).toBe(50);
    expect(r.limitations.map((l) => l.code)).toContain('NOT_APPLICABLE_PENDING_APPROVAL');
  });
  it('an approved not-applicable mandatory control does not block', () => {
    const r = run([
      control({ status: 'VERIFIED' }),
      control({ applicability: 'NOT_APPLICABLE_APPROVED', status: 'UNKNOWN' }),
    ]);
    expect(r.openMandatoryCount).toBe(0);
    expect(r.ready).toBe(true);
    expect(r.scorePercent).toBe(100);
  });
  it('a proposed not-applicable mandatory control still blocks until approved', () => {
    expect(
      run([control({ status: 'VERIFIED' }), control({ applicability: 'NOT_APPLICABLE_PROPOSED' })])
        .ready,
    ).toBe(false);
  });
  it('undetermined applicability counts as applicable and blocks, with a summary blocker', () => {
    const r = run(
      [
        control({ status: 'VERIFIED' }),
        control({ applicability: 'UNDETERMINED', isMandatory: false }),
      ],
      2,
    );
    expect(r.undeterminedCount).toBe(1);
    expect(r.applicableCount).toBe(2);
    expect(r.ready).toBe(false);
    expect(r.blockers).toContainEqual({ kind: 'APPLICABILITY_UNDETERMINED', count: 1 });
    expect(r.limitations.map((l) => l.code)).toEqual(
      expect.arrayContaining(['UNANSWERED_QUESTIONS', 'UNDETERMINED_CONTROLS']),
    );
  });
  it('a mandatory undetermined control names APPLICABILITY_UNDETERMINED as its reason', () => {
    const r = run([control({ applicability: 'UNDETERMINED' })]);
    expect(r.blockers[0]).toMatchObject({ reason: 'APPLICABILITY_UNDETERMINED' });
  });
  it('with nothing applicable the score is 0 and nothing is ready', () => {
    const r = run([control({ applicability: 'NOT_APPLICABLE_APPROVED' })]);
    expect(r.scorePercent).toBe(0);
    expect(r.ready).toBe(false);
    expect(r.limitations.map((l) => l.code)).toContain('NO_APPLICABLE_CONTROLS');
    expect(run([]).ready).toBe(false);
  });
  it('groups by Rule 6 clause and category', () => {
    const r = run([
      control({ status: 'VERIFIED', rule6Clause: 'a', category: 'X' }),
      control({ status: 'GAP', rule6Clause: 'a', category: 'X' }),
      control({ status: 'VERIFIED', rule6Clause: 'b', category: 'Y', isMandatory: false }),
      control({ rule6Clause: null, category: 'Y', isMandatory: false }),
    ]);
    expect(r.byRule6Clause).toEqual({
      a: { applicable: 2, verified: 1, open_mandatory: 1 },
      b: { applicable: 1, verified: 1, open_mandatory: 0 },
    });
    expect(r.byCategory.Y).toEqual({ applicable: 2, verified: 1, open_mandatory: 0 });
  });
  it('always carries the not-a-legal-opinion limitation and the fixed label', () => {
    const r = run([control({ status: 'VERIFIED' })]);
    expect(r.limitations[0]).toMatchObject({ code: 'NOT_A_LEGAL_OPINION' });
    expect(READINESS_LABEL).toBe('Readiness score, not a legal opinion');
    expect(r.limitations.map((l) => l.code)).toContain('MANUAL_STATUS');
  });
  it('notes controls whose requirements take effect later, and still counts them', () => {
    const r = run([control({ status: 'VERIFIED', futureEffectiveAt: new Date('2099-01-01') })]);
    expect(r.applicableCount).toBe(1);
    expect(r.limitations.map((l) => l.code)).toContain('REQUIREMENTS_NOT_YET_EFFECTIVE');
  });
});

describe('catalogue format', () => {
  it('accepts the synthetic catalogue (object, JSON and YAML)', () => {
    const doc = syntheticCatalogue();
    expect(validateCatalogue(doc).controls).toHaveLength(4);
    expect(parseCatalogueText('json', JSON.stringify(doc)).version).toBe('0.0.1-test');
    const yaml = [
      'format: dpdp-catalogue/1',
      'framework: { code: TEST-FW, name: Synthetic framework }',
      'version: "1"',
      'legal_source_note: Synthetic.',
      'requirements:',
      '  - { reference: TEST-REQ-1, title: T, summary: S, source_citation: C }',
      'controls:',
      '  - code: TEST-CTL-1',
      '    title: T',
      '    description: D',
      '    category: TEST-CAT',
      '    requirements: [TEST-REQ-1]',
      '    evidence_criteria: [{ criterion: C, evidence_type: FILE }]',
    ].join('\n');
    const parsed = parseCatalogueText('yaml', yaml);
    expect(parsed.controls[0]!.is_mandatory).toBe(true); // default
    expect(parsed.questions).toEqual([]);
  });

  const problems = (doc: unknown): string[] => {
    try {
      validateCatalogue(doc);
      return [];
    } catch (e) {
      if (e instanceof CatalogueFormatError) return e.issues.map((i) => `${i.path}: ${i.message}`);
      throw e;
    }
  };

  it('reports every problem with its path', () => {
    const doc = syntheticCatalogue();
    doc.controls[1]!.requirements = ['TEST-REQ-9'];
    doc.controls[2]!.applies_when = { all_of: [{ question: 'TEST-Q-9', equals: true }] };
    doc.controls[0]!.code = doc.controls[3]!.code;
    const found = problems(doc);
    expect(
      found.some((p) => p.includes('controls[1].requirements[0]') && p.includes('TEST-REQ-9')),
    ).toBe(true);
    expect(
      found.some((p) => p.includes('controls[2].applies_when') && p.includes('TEST-Q-9')),
    ).toBe(true);
    expect(found.some((p) => p.includes('duplicate'))).toBe(true);
  });
  it('rejects unknown keys, a wrong format tag, bad Rule 6 tags and empty controls', () => {
    expect(problems({ ...syntheticCatalogue(), extra: 1 }).length).toBeGreaterThan(0);
    expect(problems({ ...syntheticCatalogue(), format: 'something/2' }).length).toBeGreaterThan(0);
    const bad = syntheticCatalogue();
    (bad.controls[0] as { rule6_clause?: string }).rule6_clause = 'h';
    expect(problems(bad).length).toBeGreaterThan(0);
    expect(problems({ ...syntheticCatalogue(), controls: [] }).length).toBeGreaterThan(0);
  });
  it('rules must type-check against their question', () => {
    const doc = syntheticCatalogue();
    doc.controls[1]!.applies_when = { all_of: [{ question: 'TEST-Q-1', equals: 'yes' }] };
    doc.controls[2]!.applies_when = { all_of: [{ question: 'TEST-Q-3', equals: 'medium' }] };
    doc.controls[3]!.applies_when = { all_of: [{ question: 'TEST-Q-1', includes: true }] };
    expect(problems(doc).length).toBeGreaterThanOrEqual(3);
  });
  it('choice questions need options and others must not have them', () => {
    const doc = syntheticCatalogue();
    delete (doc.questions[2] as { options?: unknown }).options;
    (doc.questions[0] as { options?: unknown }).options = [{ value: 'x', label: 'X' }];
    expect(problems(doc).length).toBe(2);
  });
  it('reports bad JSON/YAML text without a stack trace', () => {
    expect(() => parseCatalogueText('json', '{nope')).toThrow(CatalogueFormatError);
    expect(() => parseCatalogueText('yaml', 'a: [')).toThrow(CatalogueFormatError);
  });
});

describe('in-memory evidence port', () => {
  it('returns only unexpired evidence of the right tenant', async () => {
    const port = new InMemoryEvidencePort();
    const now = new Date('2030-01-01T00:00:00Z');
    port.link('t1', 'c1', { evidenceId: 'e1', expiresAt: null });
    port.link('t1', 'c1', { evidenceId: 'e2', expiresAt: new Date('2029-01-01T00:00:00Z') });
    port.link('t2', 'c1', { evidenceId: 'e3', expiresAt: null });
    const got = await port.validEvidence(undefined as never, 't1', ['c1', 'c2'], now);
    expect([...got.keys()]).toEqual(['c1']);
    expect(got.get('c1')!.map((e) => e.evidenceId)).toEqual(['e1']);
  });
});
