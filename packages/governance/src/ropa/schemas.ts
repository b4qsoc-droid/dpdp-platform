/**
 * M20 Record of Processing Activity (RoPA): request shapes and cross-field rules.
 *
 * The legal owner confirms which Section 7 clause applies to a legitimate use. The code only
 * checks that one is named (the database enforces the same rule), it never decides applicability.
 */
import { z } from 'zod';

export const LAWFUL_GROUNDS = ['CONSENT', 'LEGITIMATE_USE'] as const;
export const LEGITIMATE_USE_CLAUSES = [
  'S7_A',
  'S7_B',
  'S7_C',
  'S7_D',
  'S7_E',
  'S7_F',
  'S7_G',
  'S7_H',
  'S7_I',
] as const;
export const ROPA_STATUSES = ['DRAFT', 'IN_REVIEW', 'APPROVED', 'ARCHIVED'] as const;
export type RopaStatus = (typeof ROPA_STATUSES)[number];

const uuid = z.uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
const country = z.string().regex(/^[A-Z]{2}$/);

const fields = {
  name: text(200),
  description: text(2000).nullish(),
  /** A D2 purpose, by id. */
  purpose_id: uuid,
  lawful_ground: z.enum(LAWFUL_GROUNDS),
  legitimate_use_clause: z.enum(LEGITIMATE_USE_CLAUSES).nullish(),
  ground_rationale: text(2000).nullish(),
  data_principal_categories: z.array(text(100)).max(50),
  involves_children_data: z.boolean(),
  involves_cross_border: z.boolean(),
  cross_border_country_codes: z.array(country).max(50),
  department_id: uuid.nullish(),
  owner_user_id: uuid.nullish(),
  retention_rule_id: uuid.nullish(),
  next_review_at: z.iso.datetime().nullish(),
  /** Systems that hold the data (M17). At least one. */
  data_asset_ids: z.array(uuid).min(1).max(200),
  data_element_ids: z.array(uuid).max(200),
  recipient_ids: z.array(uuid).max(200),
};

export const ropaCreateSchema = z
  .object({
    ...fields,
    data_principal_categories: fields.data_principal_categories.default([]),
    involves_children_data: fields.involves_children_data.default(false),
    involves_cross_border: fields.involves_cross_border.default(false),
    cross_border_country_codes: fields.cross_border_country_codes.default([]),
    data_element_ids: fields.data_element_ids.default([]),
    recipient_ids: fields.recipient_ids.default([]),
  })
  .strict();

export const ropaUpdateSchema = z
  .object(fields)
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

export const ropaTransitionSchema = z.object({ to_status: z.enum(ROPA_STATUSES) }).strict();

export type RopaCreate = z.infer<typeof ropaCreateSchema>;
export type RopaUpdate = z.infer<typeof ropaUpdateSchema>;

/** The facts the cross-field rules look at. */
export interface RopaRuleState {
  lawful_ground: (typeof LAWFUL_GROUNDS)[number];
  legitimate_use_clause: string | null | undefined;
  involves_cross_border: boolean;
  cross_border_country_codes: readonly string[];
  purpose_id: string | null | undefined;
  data_asset_ids: readonly string[];
}

export interface RuleViolation {
  field: string;
  code: string;
}

/** A record cannot be saved without a lawful ground, a purpose and at least one data asset. */
export function ropaViolations(s: RopaRuleState): RuleViolation[] {
  const v: RuleViolation[] = [];
  if (!s.lawful_ground) v.push({ field: 'lawful_ground', code: 'required' });
  if (!s.purpose_id) v.push({ field: 'purpose_id', code: 'required' });
  if (s.data_asset_ids.length === 0) v.push({ field: 'data_asset_ids', code: 'at_least_one' });
  if (s.lawful_ground === 'LEGITIMATE_USE' && !s.legitimate_use_clause) {
    v.push({ field: 'legitimate_use_clause', code: 'required_for_legitimate_use' });
  }
  if (s.lawful_ground === 'CONSENT' && s.legitimate_use_clause) {
    v.push({ field: 'legitimate_use_clause', code: 'not_allowed_for_consent' });
  }
  if (s.involves_cross_border && s.cross_border_country_codes.length === 0) {
    v.push({ field: 'cross_border_country_codes', code: 'required_for_cross_border' });
  }
  if (!s.involves_cross_border && s.cross_border_country_codes.length > 0) {
    v.push({ field: 'cross_border_country_codes', code: 'not_allowed_without_cross_border' });
  }
  return v;
}

/** Allowed status moves. Editing an APPROVED record sends it back to DRAFT (see service). */
export const ROPA_TRANSITIONS: Readonly<Record<RopaStatus, readonly RopaStatus[]>> = {
  DRAFT: ['IN_REVIEW', 'ARCHIVED'],
  IN_REVIEW: ['DRAFT', 'APPROVED', 'ARCHIVED'],
  APPROVED: ['ARCHIVED'],
  ARCHIVED: [],
};

export const recipientCreateSchema = z
  .object({
    name: text(200),
    recipient_type: z.enum([
      'DATA_PROCESSOR',
      'DATA_FIDUCIARY',
      'GOVERNMENT_AUTHORITY',
      'INTERNAL_TEAM',
      'OTHER',
    ]),
    vendor_id: uuid.nullish(),
    country_code: country.nullish(),
    description: text(1000).nullish(),
  })
  .strict();
export type RecipientCreate = z.infer<typeof recipientCreateSchema>;
