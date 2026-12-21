/**
 * M22 retention rules and legal holds: request shapes and rules.
 *
 * No statutory period is built in. Rule 8(3) and sector laws set specific minimum retention, so a
 * rule always names its own legal basis and the legal owner approves it. The platform never picks
 * a period for a client and never deletes anything on a schedule.
 */
import { z } from 'zod';
import type { RuleViolation } from '../ropa/schemas.js';

export const RETENTION_TRIGGERS = [
  'FROM_COLLECTION',
  'PURPOSE_COMPLETION',
  'LAST_INTERACTION',
  'CONTRACT_END',
  'CONSENT_WITHDRAWAL',
  'STATUTORY_PERIOD',
  'MANUAL_REVIEW',
] as const;

const uuid = z.uuid();
const text = (max: number) => z.string().trim().min(1).max(max);

const ruleFields = {
  name: text(200),
  description: text(2000).nullish(),
  trigger: z.enum(RETENTION_TRIGGERS),
  retention_period_days: z.number().int().min(1).max(36500).nullish(),
  /** The statute, contract or policy that justifies the period. Required. */
  legal_basis: text(1000),
  minimum_retention_note: text(1000).nullish(),
  /** True only for classes of processing where Rule 8(2) advance erasure intimation applies. */
  requires_advance_notice: z.boolean(),
  advance_notice_hours: z.number().int().min(1).max(8760).nullish(),
  review_interval_days: z.number().int().min(1).max(3650).nullish(),
};

export const retentionCreateSchema = z
  .object({
    ...ruleFields,
    requires_advance_notice: ruleFields.requires_advance_notice.default(false),
  })
  .strict();

export const retentionUpdateSchema = z
  .object(ruleFields)
  .partial()
  .extend({ is_active: z.boolean().optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

export type RetentionCreate = z.infer<typeof retentionCreateSchema>;
export type RetentionUpdate = z.infer<typeof retentionUpdateSchema>;

export interface RetentionRuleState {
  retention_period_days?: number | null;
  review_interval_days?: number | null;
  requires_advance_notice: boolean;
  advance_notice_hours?: number | null;
}

export function retentionViolations(s: RetentionRuleState): RuleViolation[] {
  const v: RuleViolation[] = [];
  if (s.retention_period_days == null && s.review_interval_days == null) {
    v.push({ field: 'retention_period_days', code: 'period_or_review_interval_required' });
  }
  if (s.requires_advance_notice && s.advance_notice_hours == null) {
    v.push({ field: 'advance_notice_hours', code: 'required_for_advance_notice' });
  }
  if (!s.requires_advance_notice && s.advance_notice_hours != null) {
    v.push({ field: 'advance_notice_hours', code: 'not_allowed_without_advance_notice' });
  }
  return v;
}

export const legalHoldCreateSchema = z
  .object({
    name: text(200),
    reason: text(1000),
    /** A pseudonymous data principal (D2 subjects.id), never a name or contact detail. */
    subject_id: uuid.nullish(),
    data_asset_id: uuid.nullish(),
    processing_activity_id: uuid.nullish(),
    scope_description: text(1000).nullish(),
  })
  .strict()
  .refine(
    (v) => !!(v.subject_id || v.data_asset_id || v.processing_activity_id || v.scope_description),
    {
      message: 'A hold needs a scope: a subject, asset, activity or a description',
      path: ['scope_description'],
    },
  );

export type LegalHoldCreate = z.infer<typeof legalHoldCreateSchema>;
