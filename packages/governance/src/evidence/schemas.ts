/** M29 evidence and M38 review: request shapes. */
import { z } from 'zod';
import { MAX_UPLOAD_BYTES } from '../storage/file-type.js';

export const EVIDENCE_TYPES = [
  'FILE',
  'URL',
  'SYSTEM_RECORD',
  'ATTESTATION',
  'SCREENSHOT',
] as const;
export const FILE_EVIDENCE_TYPES: readonly string[] = ['FILE', 'SCREENSHOT'];
export const EVIDENCE_STATUSES = [
  'SUBMITTED',
  'IN_REVIEW',
  'ACCEPTED',
  'REJECTED',
  'EXPIRED',
  'SUPERSEDED',
] as const;

const uuid = z.uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
const instant = z.iso.datetime();

export const uploadStartSchema = z
  .object({
    file_name: text(255),
    size_bytes: z.number().int().min(1).max(MAX_UPLOAD_BYTES),
    /** SHA-256 of the file, lower-case hex. Checked again on the server. */
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

/** Exactly one target per link (database CHECK too). */
export const linkTargetSchema = z
  .object({
    control_id: uuid.optional(),
    task_id: uuid.optional(),
    finding_id: uuid.optional(),
  })
  .strict()
  .refine(
    (v) => [v.control_id, v.task_id, v.finding_id].filter((x) => x !== undefined).length === 1,
    { message: 'Exactly one of control_id, task_id or finding_id' },
  );

export const evidenceCreateSchema = z
  .object({
    title: text(200),
    description: text(2000).nullish(),
    evidence_type: z.enum(EVIDENCE_TYPES),
    file_object_id: uuid.optional(),
    url: z
      .url()
      .max(2048)
      .refine((u) => /^https?:\/\//i.test(u), { message: 'http or https only' })
      .optional(),
    /** Where it came from, e.g. "Manual upload", "Consent ledger export". */
    source: text(200),
    collected_at: instant,
    scope_description: text(1000).nullish(),
    expires_at: instant.nullish(),
    links: z.array(linkTargetSchema).max(50).default([]),
  })
  .strict()
  .superRefine((v, ctx) => {
    const fileType = FILE_EVIDENCE_TYPES.includes(v.evidence_type);
    const add = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [path], message });
    if (fileType && !v.file_object_id) add('file_object_id', 'required for this evidence type');
    if (!fileType && v.file_object_id) add('file_object_id', 'only for FILE or SCREENSHOT');
    if (fileType && v.url) add('url', 'not allowed with a file');
    if (v.evidence_type === 'URL' && !v.url) add('url', 'required for URL evidence');
    if (v.evidence_type !== 'URL' && !fileType && v.url) add('url', 'only for URL evidence');
    if (v.expires_at && new Date(v.expires_at) <= new Date(v.collected_at)) {
      add('expires_at', 'must be after collected_at');
    }
  });

export const reviewSchema = z
  .object({
    decision: z.enum(['APPROVED', 'REJECTED']),
    rationale: text(1000),
    /** Until when an approval holds. After this date the evidence expires. */
    valid_until: instant.nullish(),
  })
  .strict()
  .refine((v) => !(v.decision === 'REJECTED' && v.valid_until), {
    message: 'valid_until applies to an approval only',
    path: ['valid_until'],
  });

export type UploadStart = z.infer<typeof uploadStartSchema>;
export type LinkTarget = z.infer<typeof linkTargetSchema>;
export type EvidenceCreate = z.infer<typeof evidenceCreateSchema>;
export type ReviewInput = z.infer<typeof reviewSchema>;
