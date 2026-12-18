/**
 * M24 vendors / processors register: request shapes.
 *
 * Not stored on purpose: the vendor contact e-mail. The existing column is plain text, and
 * personal data columns must be encrypted (CLAUDE.md). Add it with the encryption helper when
 * the schema gets an encrypted column.
 */
import { z } from 'zod';
import { SEVERITIES } from '../classification/schemas.js';

export const VENDOR_ROLES = ['DATA_PROCESSOR', 'DATA_FIDUCIARY', 'NO_PERSONAL_DATA'] as const;
export const VENDOR_STATUSES = ['PROPOSED', 'ACTIVE', 'UNDER_REVIEW', 'OFFBOARDED'] as const;
export type VendorStatus = (typeof VENDOR_STATUSES)[number];
export const DUE_DILIGENCE = [
  'NOT_STARTED',
  'IN_PROGRESS',
  'SATISFACTORY',
  'CONCERNS',
  'UNSATISFACTORY',
] as const;
export const CONTRACT_TYPES = [
  'DATA_PROCESSING_AGREEMENT',
  'MASTER_SERVICES_AGREEMENT',
  'STATEMENT_OF_WORK',
  'NON_DISCLOSURE_AGREEMENT',
  'OTHER',
] as const;

const uuid = z.uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
const instant = z.iso.datetime();
const country = z.string().regex(/^[A-Z]{2}$/);

const vendorFields = {
  name: text(200),
  role: z.enum(VENDOR_ROLES),
  services: text(1000).nullish(),
  country_code: country.nullish(),
  processing_country_codes: z.array(country).max(50),
  owner_user_id: uuid.nullish(),
  next_review_at: instant.nullish(),
};

export const vendorCreateSchema = z
  .object({
    ...vendorFields,
    processing_country_codes: vendorFields.processing_country_codes.default([]),
  })
  .strict();
export const vendorUpdateSchema = z
  .object(vendorFields)
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });
export const vendorTransitionSchema = z.object({ to_status: z.enum(VENDOR_STATUSES) }).strict();

/** OFFBOARDED is final. Offboarding the data itself is erasure work (M23). */
export const VENDOR_TRANSITIONS: Readonly<Record<VendorStatus, readonly VendorStatus[]>> = {
  PROPOSED: ['ACTIVE', 'OFFBOARDED'],
  ACTIVE: ['UNDER_REVIEW', 'OFFBOARDED'],
  UNDER_REVIEW: ['ACTIVE', 'OFFBOARDED'],
  OFFBOARDED: [],
};

const clause = z.boolean().nullish();
export const contractCreateSchema = z
  .object({
    contract_type: z.enum(CONTRACT_TYPES),
    title: text(200),
    evidence_id: uuid.nullish(),
    signed_at: instant.nullish(),
    effective_at: instant.nullish(),
    expires_at: instant.nullish(),
    /** The clause checklist is ticked by a reviewer. It is never inferred. */
    has_security_safeguards_clause: clause,
    has_breach_notification_clause: clause,
    has_deletion_return_clause: clause,
    has_subprocessing_clause: clause,
  })
  .strict()
  .refine(
    (v) => !(v.effective_at && v.expires_at) || new Date(v.expires_at) > new Date(v.effective_at),
    {
      message: 'expires_at must be after effective_at',
      path: ['expires_at'],
    },
  );

/** Flat questionnaire: short keys, boolean or short text answers. No personal data. */
const questionnaire = z
  .record(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/), z.union([z.boolean(), z.string().max(200)]))
  .refine((r) => Object.keys(r).length <= 50, { message: 'At most 50 answers' });

export const assessmentCreateSchema = z
  .object({
    questionnaire: questionnaire.default({}),
    result: z.enum(DUE_DILIGENCE),
    risk_rating: z.enum(SEVERITIES).nullish(),
    notes: text(1000).nullish(),
    next_review_at: instant.nullish(),
  })
  .strict();

export type VendorCreate = z.infer<typeof vendorCreateSchema>;
export type VendorUpdate = z.infer<typeof vendorUpdateSchema>;
export type ContractCreate = z.infer<typeof contractCreateSchema>;
export type AssessmentCreate = z.infer<typeof assessmentCreateSchema>;
