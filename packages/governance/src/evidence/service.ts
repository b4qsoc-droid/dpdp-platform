/**
 * M29 evidence and M38 evidence review. Runs inside the caller's withTenant() transaction.
 *
 * Files: uploads land in the quarantine bucket via a signed PUT. Attaching one to evidence
 * verifies size, content type (magic bytes + extension) and SHA-256 on the server. A file is
 * usable as accepted evidence only after a scanner reports CLEAN (recordScanResult). There is no
 * scanner in this repository yet: see docs/M29-M38-EVIDENCE.md.
 *
 * Evidence counts only while ACCEPTED and not expired. When it stops counting (expiry, or an
 * accepted item is rejected), linked VERIFIED controls go back to IN_REVIEW and an
 * `evidence.invalidated` outbox event tells D1's readiness engine.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  tenantJobPayload,
  withTenantJob,
  writeAuditEvent,
  type Prisma,
  type TenantContext,
  type TenantDb,
  type TenantJobPayload,
} from '@dpdp/database';
import { GovernanceError } from '../errors.js';
import type { Actor } from '../inventory/service.js';
import {
  ALLOWED_TYPES,
  MAX_UPLOAD_BYTES,
  SNIFF_BYTES,
  detectAllowedType,
  extensionOf,
  sanitizeFileName,
} from '../storage/file-type.js';
import type { ObjectStorage } from '../storage/types.js';
import {
  FILE_EVIDENCE_TYPES,
  type EvidenceCreate,
  type LinkTarget,
  type ReviewInput,
  type UploadStart,
} from './schemas.js';

const iso = (d: Date | null) => (d ? d.toISOString() : null);

// ---- Upload (quarantine) ---------------------------------------------------------------------

export interface UploadStarted {
  file_object_id: string;
  upload: { method: 'PUT'; url: string; headers: Record<string, string> };
  expires_in: number;
}

/** Registers a file in quarantine and returns a short-lived signed PUT. Nothing is trusted yet. */
export async function startUpload(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  storage: ObjectStorage,
  input: UploadStart,
): Promise<UploadStarted> {
  const fileName = sanitizeFileName(input.file_name);
  const ext = extensionOf(fileName);
  const type = ALLOWED_TYPES.find((t) => ext !== null && t.extensions.includes(ext));
  if (!type) {
    throw new GovernanceError('file_rejected', 'This file type is not allowed', {
      allowed_extensions: ALLOWED_TYPES.flatMap((t) => t.extensions),
    });
  }
  const objectKey = `t/${ctx.tenantId}/evidence/${randomUUID()}`;
  const file = await db.fileObject.create({
    data: {
      tenantId: ctx.tenantId,
      purpose: 'EVIDENCE',
      bucket: storage.buckets.quarantine,
      objectKey,
      sha256: input.sha256,
      sizeBytes: BigInt(input.size_bytes),
      mimeType: type.mime, // provisional, replaced by the detected type on attach
      displayName: fileName,
      scanStatus: 'PENDING',
      uploadedById: actor.userId,
    },
    select: { id: true },
  });
  const signed = await storage.presignUpload(
    { bucket: storage.buckets.quarantine, key: objectKey },
    { contentType: type.mime, sizeBytes: input.size_bytes },
  );
  await writeAuditEvent(db, ctx, {
    action: 'file.upload_started',
    targetType: 'file_object',
    targetId: file.id,
    metadata: { size_kb: Math.ceil(input.size_bytes / 1024) },
  });
  return {
    file_object_id: file.id,
    upload: { method: 'PUT', url: signed.url, headers: signed.headers },
    expires_in: storage.signedUrlTtlSeconds,
  };
}

/** Server-side checks on an uploaded object. Deletes the object and refuses if anything is off. */
async function verifyUploadedFile(
  storage: ObjectStorage,
  file: {
    bucket: string;
    objectKey: string;
    displayName: string;
    sizeBytes: bigint;
    sha256: string;
  },
): Promise<string> {
  const ref = { bucket: file.bucket, key: file.objectKey };
  const head = await storage.head(ref);
  if (!head) throw new GovernanceError('file_not_ready', 'The file has not been uploaded yet');
  const reject = async (code: string): Promise<never> => {
    await storage.delete(ref);
    throw new GovernanceError('file_rejected', 'The uploaded file was rejected', { reason: code });
  };
  if (head.sizeBytes > MAX_UPLOAD_BYTES || BigInt(head.sizeBytes) !== file.sizeBytes) {
    return reject('size_mismatch');
  }
  const mime = detectAllowedType(await storage.readHead(ref, SNIFF_BYTES), file.displayName);
  if (!mime) return reject('content_type_not_allowed');
  if ((await storage.sha256(ref)) !== file.sha256) return reject('checksum_mismatch');
  return mime;
}

/**
 * Scanner callback (worker). CLEAN moves the object from quarantine to the evidence bucket,
 * INFECTED deletes it, ERROR leaves it in quarantine for a retry. Idempotent per final state.
 */
export async function recordScanResult(
  db: TenantDb,
  ctx: TenantContext,
  storage: ObjectStorage,
  fileObjectId: string,
  result: 'CLEAN' | 'INFECTED' | 'ERROR',
  now: Date = new Date(),
): Promise<void> {
  const file = await db.fileObject.findFirst({ where: { id: fileObjectId } });
  if (!file) throw new GovernanceError('not_found', 'Not found');
  if (file.scanStatus === 'CLEAN' || file.scanStatus === 'INFECTED') {
    throw new GovernanceError('invalid_state', 'This file was already scanned');
  }
  const quarantine = { bucket: file.bucket, key: file.objectKey };
  if (result === 'CLEAN') {
    if (!(await storage.head(quarantine))) {
      throw new GovernanceError('file_not_ready', 'The file has not been uploaded yet');
    }
    const target = { bucket: storage.buckets.evidence, key: file.objectKey };
    await storage.copy(quarantine, target);
    await storage.delete(quarantine);
    await db.fileObject.update({
      where: { tenantId_id: { tenantId: ctx.tenantId, id: file.id } },
      data: { bucket: target.bucket, scanStatus: 'CLEAN', scannedAt: now },
    });
  } else {
    if (result === 'INFECTED') await storage.delete(quarantine);
    await db.fileObject.update({
      where: { tenantId_id: { tenantId: ctx.tenantId, id: file.id } },
      data: { scanStatus: result, scannedAt: now },
    });
  }
  await writeAuditEvent(db, ctx, {
    action: 'file.scanned',
    targetType: 'file_object',
    targetId: file.id,
    metadata: { scan_status: result },
  });
}

// ---- Evidence ---------------------------------------------------------------------------------

const SELECT = {
  id: true,
  title: true,
  description: true,
  evidenceType: true,
  fileObjectId: true,
  url: true,
  source: true,
  collectedAt: true,
  scopeDescription: true,
  sha256: true,
  status: true,
  submittedById: true,
  submittedAt: true,
  expiresAt: true,
  fileObject: {
    select: { displayName: true, mimeType: true, sizeBytes: true, scanStatus: true },
  },
  links: {
    select: { id: true, controlId: true, taskId: true, findingId: true },
    orderBy: { id: 'asc' },
  },
  reviews: {
    select: {
      decision: true,
      rationale: true,
      reviewerUserId: true,
      validUntil: true,
      reviewedAt: true,
    },
    orderBy: { reviewedAt: 'desc' },
    take: 1,
  },
} satisfies Prisma.EvidenceSelect;

type Row = Prisma.EvidenceGetPayload<{ select: typeof SELECT }>;

export interface EvidenceView {
  id: string;
  title: string;
  description: string | null;
  evidence_type: string;
  file_object_id: string | null;
  url: string | null;
  source: string;
  collected_at: string;
  scope_description: string | null;
  sha256: string;
  status: string;
  submitted_by_id: string;
  submitted_at: string;
  expires_at: string | null;
  file: { display_name: string; mime_type: string; size_bytes: number; scan_status: string } | null;
  links: {
    id: string;
    control_id: string | null;
    task_id: string | null;
    finding_id: string | null;
  }[];
  latest_review: {
    decision: string;
    rationale: string;
    reviewer_user_id: string;
    valid_until: string | null;
    reviewed_at: string;
  } | null;
}

function view(r: Row): EvidenceView {
  const review = r.reviews[0];
  return {
    id: r.id,
    title: r.title,
    description: r.description,
    evidence_type: r.evidenceType,
    file_object_id: r.fileObjectId,
    url: r.url,
    source: r.source,
    collected_at: r.collectedAt.toISOString(),
    scope_description: r.scopeDescription,
    sha256: r.sha256,
    status: r.status,
    submitted_by_id: r.submittedById,
    submitted_at: r.submittedAt.toISOString(),
    expires_at: iso(r.expiresAt),
    file: r.fileObject
      ? {
          display_name: r.fileObject.displayName,
          mime_type: r.fileObject.mimeType,
          size_bytes: Number(r.fileObject.sizeBytes),
          scan_status: r.fileObject.scanStatus,
        }
      : null,
    links: r.links.map((l) => ({
      id: l.id,
      control_id: l.controlId,
      task_id: l.taskId,
      finding_id: l.findingId,
    })),
    latest_review: review
      ? {
          decision: review.decision,
          rationale: review.rationale,
          reviewer_user_id: review.reviewerUserId,
          valid_until: iso(review.validUntil),
          reviewed_at: review.reviewedAt.toISOString(),
        }
      : null,
  };
}

async function assertLinkTarget(db: TenantDb, t: LinkTarget): Promise<void> {
  const found = t.control_id
    ? await db.control.findFirst({ where: { id: t.control_id }, select: { id: true } })
    : t.task_id
      ? await db.task.findFirst({ where: { id: t.task_id }, select: { id: true } })
      : await db.finding.findFirst({ where: { id: t.finding_id! }, select: { id: true } });
  if (!found) {
    throw new GovernanceError('invalid_reference', 'Unknown link target', {
      field: t.control_id ? 'control_id' : t.task_id ? 'task_id' : 'finding_id',
    });
  }
}

const linkData = (tenantId: string, evidenceId: string, createdById: string, t: LinkTarget) => ({
  tenantId,
  evidenceId,
  createdById,
  controlId: t.control_id ?? null,
  taskId: t.task_id ?? null,
  findingId: t.finding_id ?? null,
});

export async function createEvidence(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  storage: ObjectStorage,
  input: EvidenceCreate,
  now: Date = new Date(),
): Promise<EvidenceView> {
  if (new Date(input.collected_at).getTime() > now.getTime() + 5 * 60_000) {
    throw new GovernanceError('validation_failed', 'collected_at is in the future', {
      errors: [{ field: 'collected_at', code: 'in_future' }],
    });
  }
  if (input.expires_at && new Date(input.expires_at) <= now) {
    throw new GovernanceError('validation_failed', 'expires_at is in the past', {
      errors: [{ field: 'expires_at', code: 'in_past' }],
    });
  }
  for (const link of input.links) await assertLinkTarget(db, link);

  let sha256: string;
  if (FILE_EVIDENCE_TYPES.includes(input.evidence_type)) {
    const file = await db.fileObject.findFirst({
      where: { id: input.file_object_id!, purpose: 'EVIDENCE', deletedAt: null },
    });
    // Only your own upload can be attached, and only once.
    if (!file || file.uploadedById !== actor.userId) {
      throw new GovernanceError('invalid_reference', 'Unknown file', { field: 'file_object_id' });
    }
    if (await db.evidence.findFirst({ where: { fileObjectId: file.id }, select: { id: true } })) {
      throw new GovernanceError('conflict', 'This file is already attached to evidence');
    }
    if (file.scanStatus === 'INFECTED') {
      throw new GovernanceError('file_rejected', 'The uploaded file was rejected', {
        reason: 'infected',
      });
    }
    const mime = await verifyUploadedFile(storage, file);
    if (mime !== file.mimeType) {
      await db.fileObject.update({
        where: { tenantId_id: { tenantId: ctx.tenantId, id: file.id } },
        data: { mimeType: mime },
      });
    }
    sha256 = file.sha256;
  } else {
    // No file: hash the descriptive content so the record has a fixed fingerprint.
    sha256 = createHash('sha256')
      .update(
        JSON.stringify([
          input.evidence_type,
          input.title,
          input.url ?? null,
          input.source,
          input.collected_at,
          input.scope_description ?? null,
          input.description ?? null,
        ]),
      )
      .digest('hex');
  }

  const created = await db.evidence.create({
    data: {
      tenantId: ctx.tenantId,
      title: input.title,
      description: input.description ?? null,
      evidenceType: input.evidence_type,
      fileObjectId: input.file_object_id ?? null,
      url: input.url ?? null,
      source: input.source,
      collectedAt: new Date(input.collected_at),
      scopeDescription: input.scope_description ?? null,
      sha256,
      status: 'SUBMITTED',
      submittedById: actor.userId,
      expiresAt: input.expires_at ? new Date(input.expires_at) : null,
    },
    select: { id: true },
  });
  if (input.links.length) {
    await db.evidenceLink.createMany({
      data: input.links.map((l) => linkData(ctx.tenantId, created.id, actor.userId, l)),
    });
  }
  await writeAuditEvent(db, ctx, {
    action: 'evidence.submitted',
    targetType: 'evidence',
    targetId: created.id,
    metadata: { evidence_type: input.evidence_type, link_count: input.links.length },
  });
  return getEvidence(db, created.id);
}

export async function getEvidence(db: TenantDb, id: string): Promise<EvidenceView> {
  const row = await db.evidence.findFirst({ where: { id }, select: SELECT });
  if (!row) throw new GovernanceError('not_found', 'Not found');
  return view(row);
}

/** Ownership facts for object-level authorisation: the submitter owns the evidence. */
export async function getEvidenceAccessFacts(db: TenantDb, id: string) {
  const row = await db.evidence.findFirst({ where: { id }, select: { submittedById: true } });
  if (!row) throw new GovernanceError('not_found', 'Not found');
  return { ownerUserId: row.submittedById, departmentId: null };
}

export async function listEvidence(
  db: TenantDb,
  opts: { cursor: string | null; limit: number; status?: string; controlId?: string },
): Promise<{ data: EvidenceView[]; next_cursor: string | null }> {
  const rows = await db.evidence.findMany({
    where: {
      ...(opts.status ? { status: opts.status as Row['status'] } : {}),
      ...(opts.controlId ? { links: { some: { controlId: opts.controlId } } } : {}),
      ...(opts.cursor ? { id: { gt: opts.cursor } } : {}),
    },
    select: SELECT,
    orderBy: { id: 'asc' },
    take: opts.limit + 1,
  });
  const page = rows.slice(0, opts.limit);
  return {
    data: page.map(view),
    next_cursor: rows.length > opts.limit && page.length ? page[page.length - 1]!.id : null,
  };
}

export async function linkEvidence(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  evidenceId: string,
  target: LinkTarget,
): Promise<EvidenceView> {
  const evidence = await db.evidence.findFirst({ where: { id: evidenceId }, select: { id: true } });
  if (!evidence) throw new GovernanceError('not_found', 'Not found');
  await assertLinkTarget(db, target);
  const duplicate = await db.evidenceLink.findFirst({
    where: {
      evidenceId,
      ...(target.control_id ? { controlId: target.control_id } : {}),
      ...(target.task_id ? { taskId: target.task_id } : {}),
      ...(target.finding_id ? { findingId: target.finding_id } : {}),
    },
    select: { id: true },
  });
  if (duplicate) throw new GovernanceError('conflict', 'Already linked');
  await db.evidenceLink.create({ data: linkData(ctx.tenantId, evidenceId, actor.userId, target) });
  await writeAuditEvent(db, ctx, {
    action: 'evidence.linked',
    targetType: 'evidence',
    targetId: evidenceId,
    metadata: { target_type: target.control_id ? 'control' : target.task_id ? 'task' : 'finding' },
  });
  return getEvidence(db, evidenceId);
}

/** 5-minute signed download, only for a CLEAN file and after the caller's authorisation check. */
export async function createDownloadUrl(
  db: TenantDb,
  ctx: TenantContext,
  storage: ObjectStorage,
  id: string,
): Promise<{ url: string; expires_in: number }> {
  const row = await db.evidence.findFirst({
    where: { id },
    select: {
      fileObject: {
        select: { bucket: true, objectKey: true, displayName: true, scanStatus: true },
      },
    },
  });
  if (!row) throw new GovernanceError('not_found', 'Not found');
  const file = row.fileObject;
  if (!file) throw new GovernanceError('invalid_state', 'This evidence has no file');
  if (file.scanStatus !== 'CLEAN') {
    throw new GovernanceError('file_not_ready', 'The file has not passed the malware scan');
  }
  const url = await storage.presignDownload(
    { bucket: file.bucket, key: file.objectKey },
    { fileName: file.displayName },
  );
  await writeAuditEvent(db, ctx, {
    action: 'evidence.downloaded',
    targetType: 'evidence',
    targetId: id,
  });
  return { url, expires_in: storage.signedUrlTtlSeconds };
}

// ---- Review (M38) -----------------------------------------------------------------------------

export type InvalidationReason = 'EXPIRED' | 'REJECTED';

/**
 * Evidence stopped counting. Linked VERIFIED controls go back to IN_REVIEW (history row written)
 * and an outbox event goes to D1's readiness engine. Returns the controls that were reopened.
 */
async function invalidateEvidence(
  db: TenantDb,
  ctx: TenantContext,
  evidenceId: string,
  reason: InvalidationReason,
): Promise<string[]> {
  const links = await db.evidenceLink.findMany({
    where: { evidenceId, controlId: { not: null } },
    select: { controlId: true },
  });
  const controlIds = [...new Set(links.map((l) => l.controlId!))];
  const reopened: string[] = [];
  if (controlIds.length) {
    const controls = await db.control.findMany({
      where: { id: { in: controlIds }, status: 'VERIFIED' },
      select: { id: true, applicability: true },
    });
    for (const c of controls) {
      await db.control.update({
        where: { tenantId_id: { tenantId: ctx.tenantId, id: c.id } },
        data: { status: 'IN_REVIEW' },
      });
      await db.controlStatusEvent.create({
        data: {
          tenantId: ctx.tenantId,
          controlId: c.id,
          fromStatus: 'VERIFIED',
          toStatus: 'IN_REVIEW',
          fromApplicability: c.applicability,
          toApplicability: c.applicability,
          actorType: ctx.actorType,
          actorId: ctx.actorId,
          note: reason === 'EXPIRED' ? 'Evidence expired' : 'Evidence rejected',
        },
      });
      reopened.push(c.id);
    }
  }
  await db.outboxEvent.create({
    data: {
      tenantId: ctx.tenantId,
      eventType: 'evidence.invalidated',
      aggregateType: 'evidence',
      aggregateId: evidenceId,
      payload: {
        version: 1,
        actor: { type: ctx.actorType, id: ctx.actorId },
        subject_ref: null,
        data: { evidence_id: evidenceId, reason, control_ids: controlIds },
      },
    },
  });
  await writeAuditEvent(db, ctx, {
    action: 'evidence.invalidated',
    targetType: 'evidence',
    targetId: evidenceId,
    metadata: { reason, control_count: reopened.length },
  });
  return reopened;
}

/**
 * Approve or reject. The reviewer must differ from the submitter (service check, plus a database
 * trigger). Approving needs a file that has been scanned CLEAN. `valid_until` becomes the
 * evidence expiry. Rejecting an ACCEPTED item revokes it.
 */
export async function reviewEvidence(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  id: string,
  input: ReviewInput,
  now: Date = new Date(),
): Promise<EvidenceView> {
  const evidence = await db.evidence.findFirst({
    where: { id },
    select: {
      status: true,
      submittedById: true,
      expiresAt: true,
      fileObject: { select: { scanStatus: true } },
    },
  });
  if (!evidence) throw new GovernanceError('not_found', 'Not found');
  if (evidence.submittedById === actor.userId) {
    throw new GovernanceError('separation_of_duties', 'You cannot review evidence you submitted');
  }
  const reviewable =
    evidence.status === 'SUBMITTED' ||
    evidence.status === 'IN_REVIEW' ||
    (evidence.status === 'ACCEPTED' && input.decision === 'REJECTED');
  if (!reviewable) {
    throw new GovernanceError(
      'invalid_state',
      `Evidence in status ${evidence.status} cannot be reviewed`,
    );
  }

  let expiresAt = evidence.expiresAt;
  if (input.decision === 'APPROVED') {
    if (evidence.fileObject && evidence.fileObject.scanStatus !== 'CLEAN') {
      throw new GovernanceError('file_not_ready', 'The file has not passed the malware scan');
    }
    if (input.valid_until) expiresAt = new Date(input.valid_until);
    if (expiresAt && expiresAt <= now) {
      throw new GovernanceError('validation_failed', 'The approval would already be expired', {
        errors: [{ field: 'valid_until', code: 'in_past' }],
      });
    }
  }

  await db.evidenceReview.create({
    data: {
      tenantId: ctx.tenantId,
      evidenceId: id,
      reviewerUserId: actor.userId,
      decision: input.decision,
      rationale: input.rationale,
      validUntil:
        input.decision === 'APPROVED'
          ? input.valid_until
            ? new Date(input.valid_until)
            : null
          : null,
      reviewedAt: now,
    },
  });
  await db.evidence.update({
    where: { tenantId_id: { tenantId: ctx.tenantId, id } },
    data: {
      status: input.decision === 'APPROVED' ? 'ACCEPTED' : 'REJECTED',
      ...(input.decision === 'APPROVED' ? { expiresAt } : {}),
    },
  });
  await writeAuditEvent(db, ctx, {
    action: 'evidence.reviewed',
    targetType: 'evidence',
    targetId: id,
    metadata: { decision: input.decision, from_status: evidence.status },
  });
  if (input.decision === 'REJECTED' && evidence.status === 'ACCEPTED') {
    await invalidateEvidence(db, ctx, id, 'REJECTED');
  }
  return getEvidence(db, id);
}

// ---- Expiry job -------------------------------------------------------------------------------

export interface ExpiryResult {
  expired: number;
  controls_reopened: number;
}

const EXPIRY_BATCH = 500;

/** Marks ACCEPTED evidence past its expiry as EXPIRED and reopens the controls it supported. */
export async function expireEvidence(
  db: TenantDb,
  ctx: TenantContext,
  now: Date = new Date(),
): Promise<ExpiryResult> {
  const due = await db.evidence.findMany({
    where: { status: 'ACCEPTED', expiresAt: { lte: now } },
    select: { id: true },
    orderBy: { id: 'asc' },
    take: EXPIRY_BATCH,
  });
  let reopened = 0;
  for (const e of due) {
    await db.evidence.update({
      where: { tenantId_id: { tenantId: ctx.tenantId, id: e.id } },
      data: { status: 'EXPIRED' },
    });
    reopened += (await invalidateEvidence(db, ctx, e.id, 'EXPIRED')).length;
  }
  return { expired: due.length, controls_reopened: reopened };
}

/**
 * Nightly job entry point for apps/worker (BullMQ, queue `reminders`, one job per tenant).
 * The payload comes from tenantJobPayload(ctx) and carries ids only.
 */
export function runEvidenceExpiryJob(payload: TenantJobPayload, now: Date = new Date()) {
  return withTenantJob(payload, (db, ctx) => expireEvidence(db, ctx, now));
}

export { tenantJobPayload };
