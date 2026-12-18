/**
 * A SYNTHETIC catalogue for tests. Every reference, code, title and question is an obviously fake
 * placeholder ("TEST-REQ-1", "Synthetic control one"): none of it is, or paraphrases, statutory text.
 */
import type { CatalogueDocument } from '../src/format.js';

export function syntheticCatalogue(overrides: Partial<CatalogueDocument> = {}): CatalogueDocument {
  return {
    format: 'dpdp-catalogue/1',
    framework: { code: 'TEST-FW', name: 'Synthetic framework' },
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
        is_mandatory: true,
      },
      {
        reference: 'TEST-REQ-2',
        title: 'Synthetic requirement two',
        summary: 'Synthetic summary two.',
        source_citation: 'TEST-CITE-2',
        effective_at: '2099-01-01T00:00:00Z',
        is_mandatory: true,
      },
    ],
    controls: [
      {
        code: 'TEST-CTL-1',
        title: 'Synthetic control one',
        description: 'Synthetic description one.',
        category: 'TEST-CAT-A',
        is_mandatory: true,
        requirements: ['TEST-REQ-1'],
        evidence_criteria: [{ criterion: 'Synthetic criterion', evidence_type: 'FILE' }],
        rule6_clause: 'a',
      },
      {
        code: 'TEST-CTL-2',
        title: 'Synthetic control two (needs Q1 = yes)',
        description: 'Synthetic description two.',
        category: 'TEST-CAT-A',
        is_mandatory: true,
        requirements: ['TEST-REQ-1'],
        evidence_criteria: [{ criterion: 'Synthetic criterion', evidence_type: 'ATTESTATION' }],
        applies_when: { all_of: [{ question: 'TEST-Q-1', equals: true }] },
      },
      {
        code: 'TEST-CTL-3',
        title: 'Synthetic control three (optional, needs Q2 = yes)',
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
        title: 'Synthetic control four (large only)',
        description: 'Synthetic description four.',
        category: 'TEST-CAT-B',
        is_mandatory: true,
        requirements: ['TEST-REQ-1', 'TEST-REQ-2'],
        evidence_criteria: [{ criterion: 'Synthetic criterion', evidence_type: 'SYSTEM_RECORD' }],
        applies_when: { any_of: [{ question: 'TEST-Q-3', in: ['large'] }] },
      },
    ],
    ...overrides,
  };
}
