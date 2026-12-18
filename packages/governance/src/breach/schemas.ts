/**
 * M26 breach / incident management: request shapes.
 *
 * `aware_at` starts the clock and is set once: it cannot be edited afterwards, so the deadline
 * cannot be moved by editing the record. Templates and drafts are not submissions: a notification
 * counts as sent only with a send time and delivery proof.
 */
import { z } from 'zod';
import { SEVERITIES } from '../classification/schemas.js';

export const INCIDENT_STATUSES = [
  'REPORTED',
  'TRIAGE',
  'CONFIRMED_BREACH',
  'NOT_A_BREACH',
  'CONTAINED',
  'NOTIFYING',
  'CLOSED',
] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];
export const NOTIFICATION_AUDIENCES = [
  'DATA_PRINCIPALS',
  'DATA_PROTECTION_BOARD',
  'CERT_IN',
  'OTHER_AUTHORITY',
  'DATA_FIDUCIARY_CLIENT',
] as const;
export const NOTIFICATION_KINDS = ['INTIMATION', 'DETAILED_REPORT', 'UPDATE'] as const;
export const ACTION_TYPES = ['CONTAINMENT', 'INVESTIGATION', 'REMEDIATION', 'NOTE'] as const;

const uuid = z.uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
const instant = z.iso.datetime();

const incidentFields = {
  title: text(200),
  description: text(2000).nullish(),
  severity: z.enum(SEVERITIES),
  occurred_at: instant.nullish(),
  lead_user_id: uuid.nullish(),
  affected_principals_estimate: z.number().int().min(0).max(1_000_000_000).nullish(),
  affected_principal_categories: z.array(text(100)).max(20),
  data_element_ids: z.array(uuid).max(200),
  /** Separate CERT-In assessment, recorded by a person. */
  cert_in_applicable: z.boolean().nullish(),
  cert_in_assessment_notes: text(2000).nullish(),
  root_cause: text(2000).nullish(),
  remediation: text(2000).nullish(),
};

export const incidentCreateSchema = z
  .object({
    title: incidentFields.title,
    description: incidentFields.description,
    severity: incidentFields.severity,
    occurred_at: incidentFields.occurred_at,
    /** When the organisation detected the incident. */
    detected_at: instant,
    /** When the organisation became aware of the breach. Starts the clock. Cannot be edited. */
    aware_at: instant,
    lead_user_id: incidentFields.lead_user_id,
    affected_principals_estimate: incidentFields.affected_principals_estimate,
    affected_principal_categories: incidentFields.affected_principal_categories.default([]),
    data_element_ids: incidentFields.data_element_ids.default([]),
  })
  .strict();

export const incidentUpdateSchema = z
  .object(incidentFields)
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

export const incidentTransitionSchema = z
  .object({
    to_status: z.enum(INCIDENT_STATUSES),
    /** Required to rule out a breach. */
    reason: text(1000).optional(),
  })
  .strict();

export const extensionSchema = z
  .object({
    /** New deadline for the detailed report, as granted by the Board. */
    board_extension_until: instant,
    /** The Board's reference for the extension. Required. */
    board_extension_reference: text(200),
    reason: text(1000),
  })
  .strict();

export const incidentActionSchema = z
  .object({
    action_type: z.enum(ACTION_TYPES),
    description: text(1000),
    evidence_id: uuid.nullish(),
  })
  .strict();

export const notificationCreateSchema = z
  .object({
    audience: z.enum(NOTIFICATION_AUDIENCES),
    kind: z.enum(NOTIFICATION_KINDS),
    channel: text(100).nullish(),
    /** Describe the recipients (for example "affected customers, by email"). No names or contact details. */
    recipient_description: text(500).nullish(),
    /** Draft text. A template is a draft, never a submission. */
    content_draft: text(5000).nullish(),
    due_at: instant.nullish(),
  })
  .strict();

export const notificationTransitionSchema = z
  .object({
    to_status: z.enum(['APPROVED', 'SENT', 'FAILED']),
    sent_at: instant.optional(),
    /** Delivery proof: an acknowledgement or reference number, or an evidence item. */
    delivery_reference: text(200).optional(),
    delivery_evidence_id: uuid.optional(),
  })
  .strict();

export type IncidentCreate = z.infer<typeof incidentCreateSchema>;
export type IncidentUpdate = z.infer<typeof incidentUpdateSchema>;
export type ExtensionInput = z.infer<typeof extensionSchema>;
export type IncidentActionInput = z.infer<typeof incidentActionSchema>;
export type NotificationCreate = z.infer<typeof notificationCreateSchema>;
export type NotificationTransition = z.infer<typeof notificationTransitionSchema>;
