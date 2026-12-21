/** M23 erasure (deletion tasks): request shapes. Erasure is manual and approval-gated. */
import { z } from 'zod';

export const DELETION_SOURCES = [
  'RETENTION_REVIEW',
  'PRIVACY_REQUEST',
  'CONSENT_WITHDRAWAL',
  'MANUAL',
] as const;
export const DELETION_STATUSES = [
  'PENDING_REVIEW',
  'BLOCKED_BY_HOLD',
  'AWAITING_ADVANCE_NOTICE',
  'APPROVED',
  'IN_PROGRESS',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
] as const;
export type DeletionStatus = (typeof DELETION_STATUSES)[number];

const uuid = z.uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
const instant = z.iso.datetime();

export const erasureCreateSchema = z
  .object({
    source: z.enum(DELETION_SOURCES),
    /** What will be deleted, where, and for whom. Describe it; never paste personal data. */
    scope_description: text(1000),
    retention_rule_id: uuid.nullish(),
    privacy_request_id: uuid.nullish(),
    /** Pseudonymous data principal (D2 subjects.id). */
    subject_id: uuid.nullish(),
    data_asset_id: uuid.nullish(),
    due_at: instant.nullish(),
  })
  .strict()
  .refine((v) => v.source !== 'PRIVACY_REQUEST' || !!v.privacy_request_id, {
    message: 'A privacy request source needs privacy_request_id',
    path: ['privacy_request_id'],
  })
  .refine((v) => v.source !== 'RETENTION_REVIEW' || !!v.retention_rule_id, {
    message: 'A retention review source needs retention_rule_id',
    path: ['retention_rule_id'],
  });

export const erasureCompleteSchema = z
  .object({
    /** Number of records the operator deleted, as confirmed by the system that holds them. */
    records_deleted: z.number().int().min(0).max(1_000_000_000),
    /** Evidence of the deletion: scope, operator, time and confirmation. */
    confirmation_evidence_id: uuid,
    notes: text(1000).nullish(),
  })
  .strict();

export const erasureReasonSchema = z.object({ reason: text(1000) }).strict();

export const processorTasksSchema = z.object({ vendor_ids: z.array(uuid).min(1).max(50) }).strict();

export type ErasureCreate = z.infer<typeof erasureCreateSchema>;
export type ErasureComplete = z.infer<typeof erasureCompleteSchema>;
