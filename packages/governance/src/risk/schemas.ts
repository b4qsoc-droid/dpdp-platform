/**
 * M25 privacy risk register and DPIA: request shapes and rules.
 *
 * Score = likelihood x impact on a 1 to 5 scale, always computed on the server (the database
 * checks it too). No "low / medium / high" bands are applied: the band thresholds are a client
 * decision and the platform does not invent them.
 *
 * Not settable here: a DPIA's `is_sdf_periodic` flag (it needs an approved Significant Data
 * Fiduciary applicability result from the compliance engine, D1) and the assessor's name (a plain
 * text personal-data column).
 */
import { z } from 'zod';

export const RISK_STATUSES = ['IDENTIFIED', 'ASSESSED', 'TREATING', 'ACCEPTED', 'CLOSED'] as const;
export type RiskStatus = (typeof RISK_STATUSES)[number];
export const RISK_TREATMENTS = ['MITIGATE', 'ACCEPT', 'TRANSFER', 'AVOID'] as const;
export const DPIA_STATUSES = [
  'SCHEDULED',
  'IN_PROGRESS',
  'IN_REVIEW',
  'APPROVED',
  'REJECTED',
] as const;
export type DpiaStatus = (typeof DPIA_STATUSES)[number];

const uuid = z.uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
const scale = z.number().int().min(1).max(5);
const instant = z.iso.datetime();

const riskFields = {
  title: text(200),
  description: text(2000).nullish(),
  category: text(100).nullish(),
  likelihood: scale,
  impact: scale,
  treatment: z.enum(RISK_TREATMENTS).nullish(),
  treatment_plan: text(2000).nullish(),
  residual_likelihood: scale.nullish(),
  residual_impact: scale.nullish(),
  owner_user_id: uuid.nullish(),
  processing_activity_id: uuid.nullish(),
  data_asset_id: uuid.nullish(),
  vendor_id: uuid.nullish(),
  dpia_id: uuid.nullish(),
  due_at: instant.nullish(),
};

export const riskCreateSchema = z.object(riskFields).strict();
export const riskUpdateSchema = z
  .object(riskFields)
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });
export const riskTransitionSchema = z.object({ to_status: z.enum(RISK_STATUSES) }).strict();

export const RISK_TRANSITIONS: Readonly<Record<RiskStatus, readonly RiskStatus[]>> = {
  IDENTIFIED: ['ASSESSED'],
  ASSESSED: ['TREATING', 'ACCEPTED'],
  TREATING: ['ACCEPTED', 'CLOSED', 'ASSESSED'],
  ACCEPTED: ['CLOSED', 'ASSESSED'],
  CLOSED: [],
};

export interface RiskRuleState {
  likelihood: number;
  impact: number;
  treatment?: string | null;
  treatment_plan?: string | null;
  residual_likelihood?: number | null;
  residual_impact?: number | null;
}

export interface RiskViolation {
  field: string;
  code: string;
}

export const scoreOf = (likelihood: number, impact: number) => likelihood * impact;

/** Rules that hold on every save, whatever the status. */
export function riskSaveViolations(s: RiskRuleState): RiskViolation[] {
  const v: RiskViolation[] = [];
  const hasL = s.residual_likelihood != null;
  const hasI = s.residual_impact != null;
  if (hasL !== hasI) v.push({ field: 'residual_likelihood', code: 'residual_needs_both' });
  if (
    hasL &&
    hasI &&
    scoreOf(s.residual_likelihood!, s.residual_impact!) > scoreOf(s.likelihood, s.impact)
  ) {
    v.push({ field: 'residual_likelihood', code: 'residual_exceeds_inherent' });
  }
  return v;
}

/** Extra rules to enter a status. Approval itself is checked by the route (`approve`). */
export function riskTransitionViolations(to: RiskStatus, s: RiskRuleState): RiskViolation[] {
  const v: RiskViolation[] = [];
  const plan = !!s.treatment_plan;
  if (to === 'TREATING') {
    if (!s.treatment || s.treatment === 'ACCEPT')
      v.push({ field: 'treatment', code: 'treatment_required' });
    if (!plan) v.push({ field: 'treatment_plan', code: 'plan_required' });
  }
  if (to === 'ACCEPTED') {
    if (!s.treatment) v.push({ field: 'treatment', code: 'treatment_required' });
    if (!plan) v.push({ field: 'treatment_plan', code: 'plan_required' });
    if (
      s.treatment &&
      s.treatment !== 'ACCEPT' &&
      (s.residual_likelihood == null || s.residual_impact == null)
    ) {
      v.push({ field: 'residual_likelihood', code: 'residual_required' });
    }
  }
  return v;
}

const dpiaFields = {
  title: text(200),
  processing_activity_id: uuid.nullish(),
  scheduled_for: instant.nullish(),
  conducted_at: instant.nullish(),
  is_independent_assessor: z.boolean(),
  summary: text(4000).nullish(),
  outcome: text(2000).nullish(),
  report_evidence_id: uuid.nullish(),
  next_due_at: instant.nullish(),
};

export const dpiaCreateSchema = z
  .object({
    title: dpiaFields.title,
    processing_activity_id: dpiaFields.processing_activity_id,
    scheduled_for: dpiaFields.scheduled_for,
    is_independent_assessor: dpiaFields.is_independent_assessor.default(false),
  })
  .strict();
export const dpiaUpdateSchema = z
  .object(dpiaFields)
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });
export const dpiaTransitionSchema = z.object({ to_status: z.enum(DPIA_STATUSES) }).strict();

export const DPIA_TRANSITIONS: Readonly<Record<DpiaStatus, readonly DpiaStatus[]>> = {
  SCHEDULED: ['IN_PROGRESS'],
  IN_PROGRESS: ['IN_REVIEW'],
  IN_REVIEW: ['APPROVED', 'REJECTED', 'IN_PROGRESS'],
  REJECTED: ['IN_PROGRESS'],
  APPROVED: [],
};

export type RiskCreate = z.infer<typeof riskCreateSchema>;
export type RiskUpdate = z.infer<typeof riskUpdateSchema>;
export type DpiaCreate = z.infer<typeof dpiaCreateSchema>;
export type DpiaUpdate = z.infer<typeof dpiaUpdateSchema>;
