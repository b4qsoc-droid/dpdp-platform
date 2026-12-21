/**
 * M30 audits and findings: request shapes.
 *
 * Not settable here: the `SDF_INDEPENDENT` audit type (it names a Significant Data Fiduciary
 * obligation and needs an approved SDF applicability result from D1's compliance engine) and the
 * lead auditor's name (a plain-text personal-data column).
 */
import { z } from 'zod';
import { SEVERITIES } from '../classification/schemas.js';

export const AUDIT_TYPES = ['INTERNAL', 'EXTERNAL'] as const;
export const AUDIT_STATUSES = ['PLANNED', 'FIELDWORK', 'REPORTING', 'CLOSED'] as const;
export type AuditStatus = (typeof AUDIT_STATUSES)[number];
export const FINDING_STATUSES = [
  'OPEN',
  'REMEDIATION',
  'RETEST',
  'CLOSED',
  'RISK_ACCEPTED',
] as const;
export type FindingStatus = (typeof FINDING_STATUSES)[number];

const uuid = z.uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
const instant = z.iso.datetime();

const auditFields = {
  title: text(200),
  audit_type: z.enum(AUDIT_TYPES),
  scope_description: text(2000).nullish(),
  starts_at: instant.nullish(),
  ends_at: instant.nullish(),
};

const datesOk = (v: { starts_at?: string | null; ends_at?: string | null }) =>
  !(v.starts_at && v.ends_at) || new Date(v.ends_at) > new Date(v.starts_at);

export const auditCreateSchema = z
  .object(auditFields)
  .strict()
  .refine(datesOk, { message: 'ends_at must be after starts_at', path: ['ends_at'] });
export const auditUpdateSchema = z
  .object(auditFields)
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' })
  .refine(datesOk, { message: 'ends_at must be after starts_at', path: ['ends_at'] });
export const auditTransitionSchema = z.object({ to_status: z.enum(AUDIT_STATUSES) }).strict();

export const AUDIT_TRANSITIONS: Readonly<Record<AuditStatus, readonly AuditStatus[]>> = {
  PLANNED: ['FIELDWORK'],
  FIELDWORK: ['REPORTING'],
  REPORTING: ['FIELDWORK', 'CLOSED'],
  CLOSED: [],
};

const findingFields = {
  title: text(200),
  description: text(2000),
  severity: z.enum(SEVERITIES),
  remediation_plan: text(2000).nullish(),
  owner_user_id: uuid.nullish(),
  due_at: instant.nullish(),
};

export const findingCreateSchema = z
  .object({
    ...findingFields,
    audit_id: uuid.nullish(),
    assessment_id: uuid.nullish(),
    control_id: uuid.nullish(),
  })
  .strict()
  .refine((v) => !!(v.audit_id || v.assessment_id || v.control_id), {
    message: 'A finding belongs to an audit, an assessment or a control',
    path: ['audit_id'],
  });
export const findingUpdateSchema = z
  .object(findingFields)
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });
export const findingTransitionSchema = z.object({ to_status: z.enum(FINDING_STATUSES) }).strict();
export const retestSchema = z.object({ result: z.enum(['PASSED', 'FAILED']) }).strict();

/** Closing needs a passed retest. Accepting the risk needs the `approve` permission. */
export const FINDING_TRANSITIONS: Readonly<Record<FindingStatus, readonly FindingStatus[]>> = {
  OPEN: ['REMEDIATION', 'RISK_ACCEPTED'],
  REMEDIATION: ['RETEST', 'RISK_ACCEPTED'],
  RETEST: ['CLOSED', 'REMEDIATION', 'RISK_ACCEPTED'],
  CLOSED: [],
  RISK_ACCEPTED: [],
};

export type AuditCreate = z.infer<typeof auditCreateSchema>;
export type AuditUpdate = z.infer<typeof auditUpdateSchema>;
export type FindingCreate = z.infer<typeof findingCreateSchema>;
export type FindingUpdate = z.infer<typeof findingUpdateSchema>;
