import { auditSafeSuffix } from '@dpdp/database/test-support';
/**
 * A SYNTHETIC catalogue document for the browser test (docs/CATALOGUE_FORMAT.md). Every reference,
 * code, title and question is an obviously fake placeholder; none of it is, or paraphrases, statutory
 * text. A copy of the auth package's test fixture, because e2e must not import another package's tests.
 */

export function syntheticCatalogue(overrides: Record<string, unknown> = {}) {
  return {
    format: 'dpdp-catalogue/1',
    framework: { code: `TEST-FW-${auditSafeSuffix()}`, name: 'Synthetic framework' },
    version: '0.0.1-test',
    legal_source_note: 'Synthetic test data. Not a legal source.',
    questions: [
      { key: 'TEST-Q-1', text: 'Synthetic yes/no question one?', answer_type: 'BOOLEAN' },
      { key: 'TEST-Q-2', text: 'Synthetic yes/no question two?', answer_type: 'BOOLEAN' },
      {
        key: 'TEST-Q-3',
        text: 'Synthetic choice question?',
        answer_type: 'SINGLE_CHOICE',
        options: [
          { value: 'small', label: 'Synthetic small' },
          { value: 'large', label: 'Synthetic large' },
        ],
      },
    ],
    requirements: [
      {
        reference: 'TEST-REQ-1',
        title: 'Synthetic requirement one',
        summary: 'Synthetic summary one.',
        source_citation: 'TEST-CITE-1',
      },
      {
        reference: 'TEST-REQ-2',
        title: 'Synthetic requirement two',
        summary: 'Synthetic summary two.',
        source_citation: 'TEST-CITE-2',
        effective_at: '2099-01-01T00:00:00Z',
      },
    ],
    controls: [
      {
        code: 'TEST-CTL-1',
        title: 'Synthetic control one',
        description: 'Synthetic description one.',
        category: 'TEST-CAT-A',
        requirements: ['TEST-REQ-1'],
        evidence_criteria: [{ criterion: 'Synthetic criterion', evidence_type: 'FILE' }],
        rule6_clause: 'a',
      },
      {
        code: 'TEST-CTL-2',
        title: 'Synthetic control two',
        description: 'Synthetic description two.',
        category: 'TEST-CAT-A',
        requirements: ['TEST-REQ-1'],
        evidence_criteria: [{ criterion: 'Synthetic criterion', evidence_type: 'ATTESTATION' }],
        applies_when: { all_of: [{ question: 'TEST-Q-1', equals: true }] },
      },
      {
        code: 'TEST-CTL-3',
        title: 'Synthetic control three (optional)',
        description: 'Synthetic description three.',
        category: 'TEST-CAT-B',
        is_mandatory: false,
        requirements: ['TEST-REQ-2'],
        evidence_criteria: [{ criterion: 'Synthetic criterion', evidence_type: 'URL' }],
        review_interval_days: 30,
        rule6_clause: 'b',
        applies_when: { all_of: [{ question: 'TEST-Q-2', equals: true }] },
      },
      {
        code: 'TEST-CTL-4',
        title: 'Synthetic control four',
        description: 'Synthetic description four.',
        category: 'TEST-CAT-B',
        requirements: ['TEST-REQ-1', 'TEST-REQ-2'],
        evidence_criteria: [{ criterion: 'Synthetic criterion', evidence_type: 'SYSTEM_RECORD' }],
        applies_when: { any_of: [{ question: 'TEST-Q-3', in: ['large'] }] },
      },
    ],
    ...overrides,
  };
}
