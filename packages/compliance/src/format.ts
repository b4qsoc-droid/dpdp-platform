/**
 * Catalogue document format `dpdp-catalogue/1` (docs/CATALOGUE_FORMAT.md): framework -> catalogue
 * version -> requirements -> control definitions -> applicability questions, with rules that map
 * answers to controls. This file only VALIDATES a document the GRC owner supplies. It contains no
 * statutory text, no question wording and no control wording (CLAUDE.md rule 8).
 */
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { ruleQuestionKeys, type ApplicabilityRule, type JsonValue } from './applicability.js';

export const CATALOGUE_FORMAT = 'dpdp-catalogue/1';
export const MAX_DOCUMENT_CHARS = 2_000_000;
export const RULE6_CLAUSES = ['a', 'b', 'c', 'd', 'e', 'f', 'g'] as const;
export const ANSWER_TYPES = ['BOOLEAN', 'SINGLE_CHOICE', 'MULTI_CHOICE', 'TEXT', 'NUMBER'] as const;
export const EVIDENCE_TYPES = [
  'FILE',
  'URL',
  'SYSTEM_RECORD',
  'ATTESTATION',
  'SCREENSHOT',
] as const;

/** Printable text; newlines and tabs are fine, other control characters are not. */
const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^(?:[^\p{Cc}]|[\n\r\t])*$/u, 'control characters are not allowed');
const key = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/, 'use letters, digits and _ . : -');
const dateTime = z.iso.datetime({ offset: true });

const jsonValue: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string().max(500),
    z.number().finite(),
    z.boolean(),
    z.null(),
    z.array(jsonValue).max(50),
  ]),
);

const condition = z
  .strictObject({
    question: key,
    equals: jsonValue.optional(),
    in: z.array(jsonValue).min(1).max(50).optional(),
    includes: jsonValue.optional(),
  })
  .refine(
    (c) => [c.equals, c.in, c.includes].filter((v) => v !== undefined).length === 1,
    'give exactly one of equals, in, includes',
  );

const rule = z
  .strictObject({
    all_of: z.array(condition).min(1).max(20).optional(),
    any_of: z.array(condition).min(1).max(20).optional(),
  })
  .refine((r) => r.all_of || r.any_of, 'give all_of and/or any_of');

const option = z.strictObject({ value: z.string().min(1).max(80), label: text(200) });

const question = z.strictObject({
  key,
  text: text(1000),
  help_text: text(2000).optional(),
  answer_type: z.enum(ANSWER_TYPES),
  options: z.array(option).min(1).max(50).optional(),
});

const requirement = z.strictObject({
  reference: key,
  title: text(300),
  summary: text(4000),
  source_citation: text(500),
  effective_at: dateTime.optional(),
  is_mandatory: z.boolean().default(true),
});

const control = z.strictObject({
  code: key,
  title: text(300),
  description: text(4000),
  category: key,
  is_mandatory: z.boolean().default(true),
  requirements: z.array(key).min(1).max(50),
  evidence_criteria: z
    .array(z.strictObject({ criterion: text(1000), evidence_type: z.enum(EVIDENCE_TYPES) }))
    .min(1)
    .max(20),
  rule6_clause: z.enum(RULE6_CLAUSES).optional(),
  review_interval_days: z.number().int().min(1).max(3650).optional(),
  applies_when: rule.optional(),
});

export const catalogueDocumentSchema = z.strictObject({
  format: z.literal(CATALOGUE_FORMAT),
  framework: z.strictObject({ code: key, name: text(200) }),
  version: z
    .string()
    .min(1)
    .max(40)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'use letters, digits and . _ -'),
  legal_source_note: text(2000),
  effective_at: dateTime.optional(),
  questions: z.array(question).max(200).default([]),
  requirements: z.array(requirement).min(1).max(2000),
  controls: z.array(control).min(1).max(2000),
});

export type CatalogueDocument = z.infer<typeof catalogueDocumentSchema>;
export type CatalogueControl = z.infer<typeof control>;
export type CatalogueQuestion = z.infer<typeof question>;

export interface FormatIssue {
  path: string;
  message: string;
}

export class CatalogueFormatError extends Error {
  constructor(readonly issues: FormatIssue[]) {
    super(`The catalogue document has ${issues.length} problem(s)`);
    this.name = 'CatalogueFormatError';
  }
}

const dotted = (path: ReadonlyArray<PropertyKey>) =>
  path
    .map((p) => (typeof p === 'number' ? `[${p}]` : String(p)))
    .join('.')
    .replace(/\.\[/g, '[') || '(document)';

/** Parses JSON or YAML text. Throws CatalogueFormatError with every problem found, never a stack trace. */
export function parseCatalogueText(format: 'json' | 'yaml', content: string): CatalogueDocument {
  if (content.length > MAX_DOCUMENT_CHARS) {
    throw new CatalogueFormatError([{ path: '(document)', message: 'The document is too large' }]);
  }
  let raw: unknown;
  try {
    raw = format === 'json' ? JSON.parse(content) : parseYaml(content, { maxAliasCount: 20 });
  } catch (error) {
    throw new CatalogueFormatError([
      {
        path: '(document)',
        message: `Not valid ${format.toUpperCase()}: ${error instanceof Error ? error.message.split('\n')[0] : 'parse error'}`,
      },
    ]);
  }
  return validateCatalogue(raw);
}

export function validateCatalogue(raw: unknown): CatalogueDocument {
  const parsed = catalogueDocumentSchema.safeParse(raw);
  if (!parsed.success) {
    throw new CatalogueFormatError(
      parsed.error.issues.map((i) => ({ path: dotted(i.path), message: i.message })),
    );
  }
  const doc = parsed.data;
  const issues: FormatIssue[] = [];
  const duplicates = (label: string, values: string[]) => {
    const seen = new Set<string>();
    values.forEach((v, i) => {
      if (seen.has(v)) issues.push({ path: `${label}[${i}]`, message: `duplicate "${v}"` });
      seen.add(v);
    });
  };
  duplicates(
    'questions',
    doc.questions.map((q) => q.key),
  );
  duplicates(
    'requirements',
    doc.requirements.map((r) => r.reference),
  );
  duplicates(
    'controls',
    doc.controls.map((c) => c.code),
  );

  const questions = new Map(doc.questions.map((q) => [q.key, q]));
  doc.questions.forEach((q, i) => {
    const choice = q.answer_type === 'SINGLE_CHOICE' || q.answer_type === 'MULTI_CHOICE';
    if (choice && !q.options)
      issues.push({ path: `questions[${i}].options`, message: 'choice questions need options' });
    if (!choice && q.options)
      issues.push({
        path: `questions[${i}].options`,
        message: 'only choice questions take options',
      });
    if (q.options)
      duplicates(
        `questions[${i}].options`,
        q.options.map((o) => o.value),
      );
  });

  const references = new Set(doc.requirements.map((r) => r.reference));
  doc.controls.forEach((c, i) => {
    c.requirements.forEach((ref, j) => {
      if (!references.has(ref)) {
        issues.push({
          path: `controls[${i}].requirements[${j}]`,
          message: `unknown requirement "${ref}"`,
        });
      }
    });
    const conditions = [...(c.applies_when?.all_of ?? []), ...(c.applies_when?.any_of ?? [])];
    conditions.forEach((cond) => {
      const q = questions.get(cond.question);
      const at = `controls[${i}].applies_when`;
      if (!q) {
        issues.push({ path: at, message: `unknown question "${cond.question}"` });
        return;
      }
      if (q.answer_type === 'TEXT') {
        issues.push({
          path: at,
          message: `question "${q.key}" is free text and cannot drive a rule`,
        });
        return;
      }
      if (cond.includes !== undefined && q.answer_type !== 'MULTI_CHOICE') {
        issues.push({ path: at, message: `"includes" needs a MULTI_CHOICE question ("${q.key}")` });
      }
      if (q.answer_type === 'BOOLEAN') {
        const values = [cond.equals, ...(cond.in ?? [])].filter((v) => v !== undefined);
        if (cond.includes !== undefined || values.some((v) => typeof v !== 'boolean')) {
          issues.push({
            path: at,
            message: `question "${q.key}" is yes/no: compare with true or false`,
          });
        }
      }
      if (q.answer_type === 'NUMBER') {
        const values = [cond.equals, ...(cond.in ?? [])].filter((v) => v !== undefined);
        if (values.some((v) => typeof v !== 'number')) {
          issues.push({
            path: at,
            message: `question "${q.key}" is a number: compare with numbers`,
          });
        }
      }
      if (q.options && (q.answer_type === 'SINGLE_CHOICE' || q.answer_type === 'MULTI_CHOICE')) {
        const allowed = new Set(q.options.map((o) => o.value));
        const values = [cond.equals, cond.includes, ...(cond.in ?? [])].filter(
          (v) => v !== undefined,
        );
        for (const v of values) {
          if (typeof v !== 'string' || !allowed.has(v)) {
            issues.push({
              path: at,
              message: `"${String(v)}" is not an option of question "${q.key}"`,
            });
          }
        }
      }
    });
  });
  if (issues.length > 0) throw new CatalogueFormatError(issues);
  return doc;
}

/** The rule as stored on ControlDefinition.applicabilityRule, and the question keys it reads. */
export const controlRule = (c: CatalogueControl): ApplicabilityRule | null =>
  c.applies_when ?? null;
export const controlConditionKeys = (c: CatalogueControl): string[] =>
  ruleQuestionKeys(controlRule(c));

/** Whether a questionnaire answer has the shape its question asks for. Returns a message when it does not. */
export function checkAnswerShape(
  question: { answerType: string; options: unknown },
  answer: unknown,
): string | null {
  const options = Array.isArray(question.options)
    ? new Set((question.options as Array<{ value?: unknown }>).map((o) => o.value))
    : new Set<unknown>();
  switch (question.answerType) {
    case 'BOOLEAN':
      return typeof answer === 'boolean' ? null : 'expected true or false';
    case 'NUMBER':
      return typeof answer === 'number' && Number.isFinite(answer) ? null : 'expected a number';
    case 'TEXT':
      return typeof answer === 'string' && answer.length <= 2000
        ? null
        : 'expected text of at most 2000 characters';
    case 'SINGLE_CHOICE':
      return typeof answer === 'string' && options.has(answer)
        ? null
        : 'expected one of the listed options';
    case 'MULTI_CHOICE':
      return Array.isArray(answer) &&
        answer.length <= options.size &&
        new Set(answer).size === answer.length &&
        answer.every((v) => options.has(v))
        ? null
        : 'expected a list of distinct listed options';
    default:
      return 'unsupported question type';
  }
}
