/**
 * Tenant documents (M28): policies, procedures and registers, generated from an approved template or
 * uploaded as the client's own existing document. Runs in the request's tenant transaction (RLS).
 *
 * Lifecycle of a version (the document's status follows its newest version):
 *
 *   DRAFT --submit--> IN_REVIEW --approve--> APPROVED --publish--> PUBLISHED
 *     ^                  |                                            |
 *     +-----return-------+                 a newer published version -> SUPERSEDED (derived)
 *
 *   - Only the newest version is ever a draft. A new version starts from the newest approved one
 *     (generated text is copied with its record placeholders unfilled again) or from a new upload.
 *   - Approval needs the `approve` permission. Where the workspace has more than one active
 *     CLIENT_ADMIN / PRIVACY_OFFICER the approver must not be the person who submitted it. In a
 *     one-approver workspace the submitter may approve, but only by confirming it explicitly
 *     (`confirm_self_approval`), and the version records `self_approved = true` (a CHECK keeps that flag
 *     truthful).
 *   - Approval freezes the version (database trigger). An uploaded file can be approved only once its
 *     malware scan is CLEAN (also enforced by the trigger).
 *   - Linking a document to controls records a relationship and nothing else: it never changes a
 *     control's status and is no evidence that the control is met (blueprint: "no automatic claim that
 *     generating a document satisfies a control").
 */
import { randomUUID } from 'node:crypto';
import { isUuid, type Prisma, type TenantDb } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import { iso, lockKey, pageOf, type PageArgs, type Scope } from '../common.js';
import { ComplianceError, conflict, invalid, notFound, unprocessable } from '../errors.js';
import { parseMarkdown, type Block } from './markdown.js';
import {
  fillPlaceholders,
  isoDay,
  recordPlaceholdersIn,
  sha256Hex,
  unfilledContent,
  type Placeholder,
} from './placeholders.js';
import { latestApprovedVersion, templateContentOf } from './templates.js';

export type DocumentStatus = 'DRAFT' | 'IN_REVIEW' | 'APPROVED' | 'PUBLISHED' | 'ARCHIVED';
export type VersionState = 'DRAFT' | 'IN_REVIEW' | 'APPROVED' | 'PUBLISHED' | 'SUPERSEDED';

/** Roles whose members can approve documents; their active count decides whether self-approval is allowed. */
export const APPROVER_ROLES = ['CLIENT_ADMIN', 'PRIVACY_OFFICER'] as const;

/** Uploads the platform accepts (type is checked again from the bytes when the upload completes). */
export const UPLOAD_TYPES = {
  'application/pdf': 'PDF',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'DOCX',
  'text/markdown': 'TEXT',
  'text/plain': 'TEXT',
} as const;
export type UploadContentType = keyof typeof UPLOAD_TYPES;
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

export interface ContentVersionJson {
  format: 'markdown';
  /** The editable text, with record placeholders ({{version}} …) still unfilled. */
  draft_body: string;
  /** Set at approval: draft_body with the record placeholders filled. What was approved, exactly. */
  body?: string;
}

const contentOf = (raw: Prisma.JsonValue | null): ContentVersionJson | null => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const c = raw as Partial<ContentVersionJson>;
  return {
    format: 'markdown',
    draft_body: typeof c.draft_body === 'string' ? c.draft_body : '',
    ...(typeof c.body === 'string' ? { body: c.body } : {}),
  };
};
const asJson = (c: ContentVersionJson) => c as unknown as Prisma.InputJsonValue;

// ---- Reading ------------------------------------------------------------------------------------

const VERSION_SELECT = {
  id: true,
  version: true,
  content: true,
  fileObjectId: true,
  templateVersionId: true,
  templateVersion: { select: { version: true } },
  contentHash: true,
  changeNote: true,
  effectiveAt: true,
  createdById: true,
  createdAt: true,
  submittedById: true,
  submittedAt: true,
  selfApproved: true,
  approvedById: true,
  approvedAt: true,
  publishedById: true,
  publishedAt: true,
  reviewNote: true,
  fileObject: {
    select: {
      id: true,
      displayName: true,
      sizeBytes: true,
      mimeType: true,
      scanStatus: true,
      bucket: true,
      objectKey: true,
      sha256: true,
    },
  },
} satisfies Prisma.DocumentVersionSelect;
type VersionRow = Prisma.DocumentVersionGetPayload<{ select: typeof VERSION_SELECT }>;

const DOC_SELECT = {
  id: true,
  title: true,
  documentType: true,
  templateId: true,
  template: { select: { code: true, controlCodes: true } },
  status: true,
  ownerUserId: true,
  currentVersionNo: true,
  reviewDueAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.DocumentSelect;
type DocRow = Prisma.DocumentGetPayload<{ select: typeof DOC_SELECT }>;

function versionState(v: VersionRow, latestPublished: number | null): VersionState {
  if (!v.approvedAt) return v.submittedAt ? 'IN_REVIEW' : 'DRAFT';
  if (v.publishedAt) return v.version === latestPublished ? 'PUBLISHED' : 'SUPERSEDED';
  return 'APPROVED';
}

function versionView(v: VersionRow, latestPublished: number | null): Schemas['DocumentVersion'] {
  return {
    id: v.id,
    version: v.version,
    kind: v.fileObjectId ? 'FILE' : 'CONTENT',
    state: versionState(v, latestPublished),
    content_hash: v.contentHash || null,
    change_note: v.changeNote,
    effective_at: iso(v.effectiveAt),
    template_version_id: v.templateVersionId,
    template_version: v.templateVersion?.version ?? null,
    created_by_id: v.createdById,
    created_at: v.createdAt.toISOString(),
    submitted_by_id: v.submittedById,
    submitted_at: iso(v.submittedAt),
    approved_by_id: v.approvedById,
    approved_at: iso(v.approvedAt),
    self_approved: v.selfApproved,
    published_by_id: v.publishedById,
    published_at: iso(v.publishedAt),
    review_note: v.reviewNote,
    file: v.fileObject
      ? {
          file_name: v.fileObject.displayName,
          size_bytes: Number(v.fileObject.sizeBytes),
          content_type: v.fileObject.mimeType,
          scan_status: v.fileObject.scanStatus,
          upload_completed: v.contentHash !== '',
        }
      : null,
  };
}

function summary(row: DocRow, publishedVersionNo: number | null): Schemas['DocumentSummary'] {
  return {
    id: row.id,
    title: row.title,
    document_type: row.documentType,
    source: row.templateId ? 'TEMPLATE' : 'UPLOAD',
    template_id: row.templateId,
    template_code: row.template?.code ?? null,
    status: row.status,
    owner_user_id: row.ownerUserId,
    current_version_no: row.currentVersionNo,
    published_version_no: publishedVersionNo,
    review_due_at: iso(row.reviewDueAt),
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

/** The document, or 404 for another tenant's, a missing one, or (owner-scoped roles) one they do not own. */
async function loadDocument(
  db: TenantDb,
  scope: Scope,
  id: string,
  restrictToUserId: string | null,
): Promise<DocRow> {
  if (!isUuid(id)) throw notFound();
  const row = await db.document.findFirst({
    where: {
      id,
      tenantId: scope.tenantId,
      ...(restrictToUserId ? { ownerUserId: restrictToUserId } : {}),
    },
    select: DOC_SELECT,
  });
  if (!row) throw notFound();
  return row;
}

const latestVersion = (db: TenantDb, tenantId: string, documentId: string) =>
  db.documentVersion.findFirst({
    where: { tenantId, documentId },
    orderBy: { version: 'desc' },
    select: VERSION_SELECT,
  });

async function publishedVersionNo(db: TenantDb, tenantId: string, documentId: string) {
  const v = await db.documentVersion.findFirst({
    where: { tenantId, documentId, publishedAt: { not: null } },
    orderBy: { version: 'desc' },
    select: { version: true },
  });
  return v?.version ?? null;
}

export interface DocumentFilters {
  status?: DocumentStatus | undefined;
  restrictToUserId: string | null;
}

export async function listDocuments(
  db: TenantDb,
  scope: Scope,
  filters: DocumentFilters,
  page: PageArgs,
): Promise<Schemas['DocumentPage']> {
  const rows = await db.document.findMany({
    where: {
      tenantId: scope.tenantId,
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.restrictToUserId ? { ownerUserId: filters.restrictToUserId } : {}),
      ...(page.cursor ? { id: { lt: page.cursor } } : {}),
    },
    select: {
      ...DOC_SELECT,
      versions: {
        where: { publishedAt: { not: null } },
        orderBy: { version: 'desc' },
        take: 1,
        select: { version: true },
      },
    },
    orderBy: { id: 'desc' },
    take: page.limit + 1,
  });
  const { data, next_cursor } = pageOf(rows, page.limit, (r) => r.id);
  return { data: data.map((r) => summary(r, r.versions[0]?.version ?? null)), next_cursor };
}

/** Record placeholder values for rendering a version (approval date only once approved). */
function recordValues(
  version: number,
  effectiveAt: Date | null,
  reviewDueAt: Date | null,
  approvedAt: Date | null,
): Partial<Record<Placeholder, string>> {
  return {
    version: String(version),
    ...(approvedAt ? { approval_date: isoDay(approvedAt) } : {}),
    ...(effectiveAt ? { effective_date: isoDay(effectiveAt) } : {}),
    ...(reviewDueAt ? { review_date: isoDay(reviewDueAt) } : {}),
  };
}

/** The text of a content version as a reader sees it: the approved text, or the draft with what is known filled in. */
export function renderedBody(
  v: Pick<VersionRow, 'content' | 'version' | 'effectiveAt' | 'approvedAt'>,
  reviewDueAt: Date | null,
): string | null {
  const c = contentOf(v.content);
  if (!c) return null;
  if (c.body !== undefined) return c.body;
  return fillPlaceholders(c.draft_body, recordValues(v.version, v.effectiveAt, reviewDueAt, null));
}

async function approverCount(db: TenantDb, tenantId: string): Promise<number> {
  return db.membership.count({
    where: { tenantId, status: 'ACTIVE', role: { in: [...APPROVER_ROLES] } },
  });
}

export async function getDocument(
  db: TenantDb,
  scope: Scope,
  id: string,
  restrictToUserId: string | null,
): Promise<Schemas['DocumentDetail']> {
  const doc = await loadDocument(db, scope, id, restrictToUserId);
  const versions = await db.documentVersion.findMany({
    where: { tenantId: scope.tenantId, documentId: doc.id },
    orderBy: { version: 'desc' },
    select: VERSION_SELECT,
  });
  const published = versions.find((v) => v.publishedAt)?.version ?? null;
  const latest = versions[0] ?? null;
  const draftContent = latest && !latest.approvedAt ? contentOf(latest.content) : null;

  // What to preview: the newest version with content (the draft while one is open).
  const previewSource = versions.find((v) => contentOf(v.content));
  const previewText = previewSource ? renderedBody(previewSource, doc.reviewDueAt) : null;

  const links = await db.documentControl.findMany({
    where: { tenantId: scope.tenantId, documentId: doc.id },
    select: {
      control: {
        select: {
          id: true,
          status: true,
          applicability: true,
          assessmentId: true,
          controlDefinition: { select: { code: true, title: true } },
        },
      },
    },
  });
  const linked = links.map((l) => controlRef(l.control));
  const suggested = await suggestedControls(
    db,
    scope.tenantId,
    doc,
    new Set(linked.map((c) => c.control_id)),
  );

  const exports = await db.reportSnapshot.findMany({
    where: {
      tenantId: scope.tenantId,
      reportType: 'DOCUMENT',
      parameters: { path: ['document_id'], equals: doc.id },
    },
    select: {
      id: true,
      format: true,
      status: true,
      parameters: true,
      createdAt: true,
      generatedAt: true,
      errorCode: true,
      requestedById: true,
    },
    orderBy: { id: 'desc' },
    take: 20,
  });

  return {
    ...summary(doc, published),
    versions: versions.map((v) => versionView(v, published)),
    draft: draftContent
      ? {
          version: latest!.version,
          body: draftContent.draft_body,
          unfilled_placeholders: unfilledContent(draftContent.draft_body),
          record_placeholders: recordPlaceholdersIn(draftContent.draft_body),
        }
      : null,
    preview:
      previewSource && previewText !== null
        ? {
            version: previewSource.version,
            blocks: parseMarkdown(previewText) as Schemas['DocumentPreview']['blocks'],
          }
        : null,
    controls: linked,
    suggested_controls: suggested,
    exports: exports.map(exportView),
    approver_count: await approverCount(db, scope.tenantId),
  };
}

type ControlRow = {
  id: string;
  status: string;
  applicability: string;
  assessmentId: string;
  controlDefinition: { code: string; title: string };
};
const controlRef = (c: ControlRow): Schemas['DocumentControlRef'] => ({
  control_id: c.id,
  assessment_id: c.assessmentId,
  code: c.controlDefinition.code,
  title: c.controlDefinition.title,
  status: c.status as Schemas['ControlStatus'],
  applicability: c.applicability as Schemas['ControlApplicability'],
});

/** Controls of the open assessment whose definition code the template is mapped to, not linked yet. */
async function suggestedControls(
  db: TenantDb,
  tenantId: string,
  doc: DocRow,
  linked: Set<string>,
): Promise<Schemas['DocumentControlRef'][]> {
  const codes = doc.template?.controlCodes ?? [];
  if (codes.length === 0) return [];
  const rows = await db.control.findMany({
    where: {
      tenantId,
      assessment: { status: { not: 'ARCHIVED' } },
      controlDefinition: { code: { in: codes } },
    },
    select: {
      id: true,
      status: true,
      applicability: true,
      assessmentId: true,
      controlDefinition: { select: { code: true, title: true } },
    },
    take: 100,
  });
  return rows.filter((r) => !linked.has(r.id)).map(controlRef);
}

// ---- Creating ------------------------------------------------------------------------------------

async function assertActiveMember(db: TenantDb, tenantId: string, userId: string) {
  const m = await db.membership.findFirst({
    where: { tenantId, userId, status: 'ACTIVE' },
    select: { id: true },
  });
  if (!m) throw invalid('invalid_owner', 'The owner must be an active member of this workspace');
}

export interface GenerateInput {
  templateId: string;
  title?: string | undefined;
  ownerUserId?: string | null | undefined;
  responsibleOwner?: string | undefined;
  scope?: string | undefined;
  references?: string | undefined;
  effectiveAt?: Date | null | undefined;
  reviewDueAt?: Date | null | undefined;
}

/**
 * A new document whose first draft is the template's newest APPROVED version with the content placeholders
 * filled: organisation name from the workspace profile (legal name, else the workspace name), and the
 * responsible owner, scope and references from the form (responsible owner defaults to the owner's name).
 * A value that is not given leaves its `{{placeholder}}` in the draft, where it blocks submission.
 */
export async function generateDocument(
  db: TenantDb,
  scope: Scope,
  input: GenerateInput,
  restrictToUserId: string | null,
): Promise<Schemas['DocumentDetail']> {
  if (!isUuid(input.templateId)) throw notFound();
  const tv = await latestApprovedVersion(db, input.templateId);
  if (!tv) throw notFound('No approved version of this template');
  const ownerUserId = restrictToUserId ?? input.ownerUserId ?? scope.userId;
  await assertActiveMember(db, scope.tenantId, ownerUserId);

  const [tenant, profile, owner] = await Promise.all([
    db.tenant.findUniqueOrThrow({ where: { id: scope.tenantId }, select: { name: true } }),
    db.tenantProfile.findFirst({
      where: { tenantId: scope.tenantId },
      select: { legalName: true },
    }),
    db.user.findFirst({ where: { id: ownerUserId }, select: { name: true } }),
  ]);
  const values: Partial<Record<Placeholder, string>> = {
    organisation_name: profile?.legalName || tenant.name,
    ...((input.responsibleOwner ?? owner?.name)
      ? { responsible_owner: (input.responsibleOwner ?? owner?.name)! }
      : {}),
    ...(input.scope ? { scope: input.scope } : {}),
    ...(input.references ? { references: input.references } : {}),
  };
  const draftBody = fillPlaceholders(templateContentOf(tv.content).body, values);

  const doc = await db.document.create({
    data: {
      tenantId: scope.tenantId,
      title: input.title ?? tv.template.title,
      documentType: tv.template.category,
      templateId: tv.template.id,
      status: 'DRAFT',
      ownerUserId,
      currentVersionNo: 1,
      reviewDueAt: input.reviewDueAt ?? null,
    },
    select: { id: true },
  });
  await db.documentVersion.create({
    data: {
      tenantId: scope.tenantId,
      documentId: doc.id,
      version: 1,
      content: asJson({ format: 'markdown', draft_body: draftBody }),
      contentHash: sha256Hex(draftBody),
      templateVersionId: tv.id,
      effectiveAt: input.effectiveAt ?? null,
      createdById: scope.userId,
    },
  });
  await scope.effects.audit(db, {
    action: 'document.created',
    targetType: 'document',
    targetId: doc.id,
    metadata: {
      source: 'TEMPLATE',
      templateVersionId: tv.id,
      templateVersion: tv.version,
      unfilledCount: unfilledContent(draftBody).length,
    },
  });
  return getDocument(db, scope, doc.id, restrictToUserId);
}

export interface UploadSpec {
  fileName: string;
  contentType: UploadContentType;
  sizeBytes: number;
}

export interface UploadTicket {
  bucket: string;
  objectKey: string;
  contentType: string;
  sizeBytes: number;
}

/** Storage-facing part of an upload; the route signs the URL for it. */
export interface StorageBuckets {
  quarantine: string;
}

/** A safe display name: the last path segment, without control characters, at most 120 characters. */
export function sanitiseFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const clean = base.replace(/[\p{C}"<>|:*?]/gu, '_').trim();
  return (clean || 'document').slice(0, 120);
}

function checkUpload(spec: UploadSpec) {
  if (!(spec.contentType in UPLOAD_TYPES)) {
    throw invalid(
      'unsupported_file_type',
      'Upload a PDF, a Word (.docx) file or a Markdown/text file',
    );
  }
  if (
    !Number.isInteger(spec.sizeBytes) ||
    spec.sizeBytes < 1 ||
    spec.sizeBytes > MAX_UPLOAD_BYTES
  ) {
    throw invalid('file_too_large', `A file may be at most ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`);
  }
}

async function createUploadVersion(
  db: TenantDb,
  scope: Scope,
  documentId: string,
  version: number,
  spec: UploadSpec,
  buckets: StorageBuckets,
  extra: { effectiveAt?: Date | null | undefined; changeNote?: string | null | undefined },
): Promise<UploadTicket> {
  checkUpload(spec);
  // The key is ours, never derived from the file name: t/{tenant}/documents/{uuid}.
  const objectKey = `t/${scope.tenantId}/documents/${randomUUID()}`;
  const file = await db.fileObject.create({
    data: {
      tenantId: scope.tenantId,
      purpose: 'DOCUMENT',
      bucket: buckets.quarantine,
      objectKey,
      sha256: '',
      sizeBytes: BigInt(spec.sizeBytes),
      mimeType: spec.contentType,
      displayName: sanitiseFileName(spec.fileName),
      scanStatus: 'PENDING',
      uploadedById: scope.userId,
    },
    select: { id: true },
  });
  await db.documentVersion.create({
    data: {
      tenantId: scope.tenantId,
      documentId,
      version,
      fileObjectId: file.id,
      contentHash: '',
      changeNote: extra.changeNote ?? null,
      effectiveAt: extra.effectiveAt ?? null,
      createdById: scope.userId,
    },
  });
  return {
    bucket: buckets.quarantine,
    objectKey,
    contentType: spec.contentType,
    sizeBytes: spec.sizeBytes,
  };
}

export interface UploadDocumentInput {
  title: string;
  documentType: string;
  ownerUserId?: string | null | undefined;
  reviewDueAt?: Date | null | undefined;
  effectiveAt?: Date | null | undefined;
  file: UploadSpec;
}

/** A document whose first version is the client's own file. The file waits in quarantine for its scan. */
export async function createUploadedDocument(
  db: TenantDb,
  scope: Scope,
  input: UploadDocumentInput,
  buckets: StorageBuckets,
  restrictToUserId: string | null,
): Promise<{ documentId: string; ticket: UploadTicket }> {
  checkUpload(input.file);
  const ownerUserId = restrictToUserId ?? input.ownerUserId ?? scope.userId;
  await assertActiveMember(db, scope.tenantId, ownerUserId);
  const doc = await db.document.create({
    data: {
      tenantId: scope.tenantId,
      title: input.title,
      documentType: input.documentType,
      status: 'DRAFT',
      ownerUserId,
      currentVersionNo: 1,
      reviewDueAt: input.reviewDueAt ?? null,
    },
    select: { id: true },
  });
  const ticket = await createUploadVersion(db, scope, doc.id, 1, input.file, buckets, {
    effectiveAt: input.effectiveAt,
  });
  await scope.effects.audit(db, {
    action: 'document.created',
    targetType: 'document',
    targetId: doc.id,
    metadata: {
      source: 'UPLOAD',
      contentType: input.file.contentType,
      // Audit numbers stay below 1,000,000; uploads are at most 20 MB, so kilobytes always fit.
      sizeKb: Math.ceil(input.file.sizeBytes / 1024),
    },
  });
  return { documentId: doc.id, ticket };
}

/** Starts version N+1 from the newest approved version (copy of its text) or from a new upload. */
export async function createNextVersion(
  db: TenantDb,
  scope: Scope,
  id: string,
  input: { file?: UploadSpec | undefined; changeNote?: string | null | undefined },
  buckets: StorageBuckets,
  restrictToUserId: string | null,
): Promise<{ ticket: UploadTicket | null }> {
  const doc = await loadDocument(db, scope, id, restrictToUserId);
  await lockKey(db, `document:${doc.id}`);
  if (doc.status === 'ARCHIVED') throw conflict('document_archived', 'The document is archived');
  const latest = await latestVersion(db, scope.tenantId, doc.id);
  if (!latest || !latest.approvedAt) {
    throw conflict('draft_open', 'Finish the open draft before starting a new version');
  }
  const next = latest.version + 1;
  let ticket: UploadTicket | null = null;
  if (input.file) {
    ticket = await createUploadVersion(db, scope, doc.id, next, input.file, buckets, {
      changeNote: input.changeNote,
    });
  } else {
    const source = contentOf(latest.content);
    if (!source) {
      throw invalid('file_required', 'This document is an uploaded file: upload the new version');
    }
    await db.documentVersion.create({
      data: {
        tenantId: scope.tenantId,
        documentId: doc.id,
        version: next,
        content: asJson({ format: 'markdown', draft_body: source.draft_body }),
        contentHash: sha256Hex(source.draft_body),
        templateVersionId: latest.templateVersionId,
        changeNote: input.changeNote ?? null,
        createdById: scope.userId,
      },
    });
  }
  await db.document.update({
    where: { tenantId_id: { tenantId: scope.tenantId, id: doc.id } },
    data: { currentVersionNo: next, status: 'DRAFT' },
  });
  await scope.effects.audit(db, {
    action: 'document.version_created',
    targetType: 'document',
    targetId: doc.id,
    metadata: { version: next, source: input.file ? 'UPLOAD' : 'COPY' },
  });
  return { ticket };
}

/** Bytes we recognise, from the first bytes of the stored object. Never from the client's header. */
export function detectUploadType(head: Uint8Array): 'PDF' | 'DOCX' | 'TEXT' | null {
  const starts = (sig: number[]) => sig.every((b, i) => head[i] === b);
  if (starts([0x25, 0x50, 0x44, 0x46, 0x2d])) return 'PDF'; // %PDF-
  if (starts([0x50, 0x4b, 0x03, 0x04])) return 'DOCX'; // ZIP container (OOXML)
  if (head.length === 0 || head.includes(0)) return null;
  try {
    // Valid UTF-8 (a multi-byte character cut at the end of the sample is tolerated).
    new TextDecoder('utf-8', { fatal: true }).decode(head.slice(0, Math.max(0, head.length - 3)));
    return 'TEXT';
  } catch {
    return null;
  }
}

export interface UploadedObject {
  sizeBytes: number;
  head: Uint8Array;
  sha256: string;
}

/**
 * Records that the client finished uploading a version's file: the object's size must be the one
 * declared and its bytes the declared kind; then its SHA-256 becomes the version's content hash.
 * `inspect` reads the object (the route passes the storage port); it returns null if nothing is there.
 */
export async function completeUpload(
  db: TenantDb,
  scope: Scope,
  id: string,
  versionNo: number,
  inspect: (bucket: string, key: string) => Promise<UploadedObject | null>,
  discard: (bucket: string, key: string) => Promise<void>,
  restrictToUserId: string | null,
): Promise<Schemas['DocumentVersion']> {
  const doc = await loadDocument(db, scope, id, restrictToUserId);
  await lockKey(db, `document:${doc.id}`);
  const v = await db.documentVersion.findFirst({
    where: { tenantId: scope.tenantId, documentId: doc.id, version: versionNo },
    select: VERSION_SELECT,
  });
  if (!v || !v.fileObject) throw notFound();
  if (v.contentHash !== '')
    throw conflict('upload_already_completed', 'This upload is already recorded');
  if (v.fileObject.scanStatus === 'INFECTED') {
    throw conflict('file_infected', 'The file was quarantined by the malware scan');
  }
  const obj = await inspect(v.fileObject.bucket, v.fileObject.objectKey);
  if (!obj) throw conflict('file_not_uploaded', 'The file has not been uploaded yet');
  const declared = UPLOAD_TYPES[v.fileObject.mimeType as UploadContentType];
  const detected = detectUploadType(obj.head);
  if (obj.sizeBytes !== Number(v.fileObject.sizeBytes) || detected !== declared) {
    await discard(v.fileObject.bucket, v.fileObject.objectKey);
    throw unprocessable(
      'file_type_mismatch',
      'The uploaded file is not the declared type or size; upload it again',
    );
  }
  await db.fileObject.update({
    where: { tenantId_id: { tenantId: scope.tenantId, id: v.fileObject.id } },
    data: { sha256: obj.sha256 },
  });
  await db.documentVersion.update({
    where: { tenantId_id: { tenantId: scope.tenantId, id: v.id } },
    data: { contentHash: obj.sha256 },
  });
  await scope.effects.audit(db, {
    action: 'document.upload_completed',
    targetType: 'document',
    targetId: doc.id,
    metadata: { version: versionNo, fileObjectId: v.fileObject.id },
  });
  const updated = await db.documentVersion.findUniqueOrThrow({
    where: { tenantId_id: { tenantId: scope.tenantId, id: v.id } },
    select: VERSION_SELECT,
  });
  return versionView(updated, await publishedVersionNo(db, scope.tenantId, doc.id));
}

/** The pending upload of the newest draft version, to sign a fresh upload URL for it. */
export async function pendingUpload(
  db: TenantDb,
  scope: Scope,
  id: string,
  versionNo: number,
  restrictToUserId: string | null,
): Promise<UploadTicket> {
  const doc = await loadDocument(db, scope, id, restrictToUserId);
  const v = await db.documentVersion.findFirst({
    where: { tenantId: scope.tenantId, documentId: doc.id, version: versionNo },
    select: VERSION_SELECT,
  });
  if (!v || !v.fileObject) throw notFound();
  if (v.contentHash !== '')
    throw conflict('upload_already_completed', 'This upload is already recorded');
  return {
    bucket: v.fileObject.bucket,
    objectKey: v.fileObject.objectKey,
    contentType: v.fileObject.mimeType,
    sizeBytes: Number(v.fileObject.sizeBytes),
  };
}

// ---- Editing -------------------------------------------------------------------------------------

export interface DocumentPatch {
  title?: string | undefined;
  ownerUserId?: string | null | undefined;
  reviewDueAt?: Date | null | undefined;
}

export async function updateDocument(
  db: TenantDb,
  scope: Scope,
  id: string,
  patch: DocumentPatch,
  restrictToUserId: string | null,
): Promise<Schemas['DocumentDetail']> {
  const doc = await loadDocument(db, scope, id, restrictToUserId);
  if (doc.status === 'ARCHIVED') throw conflict('document_archived', 'The document is archived');
  if (
    restrictToUserId &&
    patch.ownerUserId !== undefined &&
    patch.ownerUserId !== restrictToUserId
  ) {
    throw new ComplianceError('forbidden', 'out_of_scope', 'You can only own your own documents');
  }
  if (patch.ownerUserId) await assertActiveMember(db, scope.tenantId, patch.ownerUserId);
  await db.document.update({
    where: { tenantId_id: { tenantId: scope.tenantId, id: doc.id } },
    data: {
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.ownerUserId !== undefined ? { ownerUserId: patch.ownerUserId } : {}),
      ...(patch.reviewDueAt !== undefined ? { reviewDueAt: patch.reviewDueAt } : {}),
    },
  });
  await scope.effects.audit(db, {
    action: 'document.updated',
    targetType: 'document',
    targetId: doc.id,
    metadata: {
      titleChanged: patch.title !== undefined,
      ownerChanged: patch.ownerUserId !== undefined,
      reviewDateChanged: patch.reviewDueAt !== undefined,
    },
  });
  return getDocument(db, scope, doc.id, restrictToUserId);
}

export interface DraftPatch {
  body?: string | undefined;
  changeNote?: string | null | undefined;
  effectiveAt?: Date | null | undefined;
}

/** Saves the open draft (DRAFT only: a submitted draft is returned to DRAFT by a reviewer first). */
export async function saveDraft(
  db: TenantDb,
  scope: Scope,
  id: string,
  patch: DraftPatch,
  restrictToUserId: string | null,
): Promise<Schemas['DocumentDetail']> {
  const doc = await loadDocument(db, scope, id, restrictToUserId);
  await lockKey(db, `document:${doc.id}`);
  const v = await latestVersion(db, scope.tenantId, doc.id);
  if (!v || v.approvedAt || doc.status !== 'DRAFT') {
    throw conflict('not_draft', 'Only an open draft can be edited');
  }
  if (v.submittedAt) throw conflict('not_draft', 'The draft is in review');
  const content = contentOf(v.content);
  if (patch.body !== undefined && !content) {
    throw invalid('file_version', 'This version is an uploaded file; upload a new version instead');
  }
  await db.documentVersion.update({
    where: { tenantId_id: { tenantId: scope.tenantId, id: v.id } },
    data: {
      ...(patch.body !== undefined && content
        ? {
            content: asJson({ format: 'markdown', draft_body: patch.body }),
            contentHash: sha256Hex(patch.body),
          }
        : {}),
      ...(patch.changeNote !== undefined ? { changeNote: patch.changeNote } : {}),
      ...(patch.effectiveAt !== undefined ? { effectiveAt: patch.effectiveAt } : {}),
      reviewNote: null,
    },
  });
  await scope.effects.audit(db, {
    action: 'document.draft_saved',
    targetType: 'document',
    targetId: doc.id,
    metadata: { version: v.version, bodyChanged: patch.body !== undefined },
  });
  return getDocument(db, scope, doc.id, restrictToUserId);
}

// ---- Workflow ------------------------------------------------------------------------------------

async function openVersion(db: TenantDb, scope: Scope, doc: DocRow) {
  await lockKey(db, `document:${doc.id}`);
  const v = await latestVersion(db, scope.tenantId, doc.id);
  if (!v) throw notFound();
  return v;
}

export async function submitDocument(
  db: TenantDb,
  scope: Scope,
  id: string,
  restrictToUserId: string | null,
): Promise<Schemas['DocumentDetail']> {
  const doc = await loadDocument(db, scope, id, restrictToUserId);
  const v = await openVersion(db, scope, doc);
  if (v.approvedAt || v.submittedAt || doc.status !== 'DRAFT') {
    throw conflict('not_draft', 'Only an open draft can be submitted');
  }
  const content = contentOf(v.content);
  if (content) {
    const unfilled = unfilledContent(content.draft_body);
    if (unfilled.length > 0) {
      throw conflict('unfilled_placeholders', `Fill in: ${unfilled.join(', ')}`);
    }
    const record = recordPlaceholdersIn(content.draft_body);
    if (record.includes('effective_date') && !v.effectiveAt) {
      throw conflict('effective_date_required', 'The text uses the effective date: set it first');
    }
    if (record.includes('review_date') && !doc.reviewDueAt) {
      throw conflict('review_date_required', 'The text uses the review date: set it first');
    }
    if (content.draft_body.trim() === '') throw conflict('empty_document', 'The draft is empty');
  } else if (v.contentHash === '') {
    throw conflict('file_not_uploaded', 'The file upload has not been completed');
  }
  await db.documentVersion.update({
    where: { tenantId_id: { tenantId: scope.tenantId, id: v.id } },
    data: { submittedAt: scope.now, submittedById: scope.userId, reviewNote: null },
  });
  await db.document.update({
    where: { tenantId_id: { tenantId: scope.tenantId, id: doc.id } },
    data: { status: 'IN_REVIEW' },
  });
  await scope.effects.audit(db, {
    action: 'document.submitted',
    targetType: 'document',
    targetId: doc.id,
    metadata: { version: v.version },
  });
  return getDocument(db, scope, doc.id, restrictToUserId);
}

/** A reviewer sends the submission back to DRAFT with a note (kept on the version, not in the audit row). */
export async function returnDocument(
  db: TenantDb,
  scope: Scope,
  id: string,
  note: string,
): Promise<Schemas['DocumentDetail']> {
  const doc = await loadDocument(db, scope, id, null);
  const v = await openVersion(db, scope, doc);
  if (v.approvedAt || !v.submittedAt)
    throw conflict('not_in_review', 'Only a submitted draft can be returned');
  await db.documentVersion.update({
    where: { tenantId_id: { tenantId: scope.tenantId, id: v.id } },
    data: { submittedAt: null, submittedById: null, reviewNote: note },
  });
  await db.document.update({
    where: { tenantId_id: { tenantId: scope.tenantId, id: doc.id } },
    data: { status: 'DRAFT' },
  });
  await scope.effects.audit(db, {
    action: 'document.returned',
    targetType: 'document',
    targetId: doc.id,
    metadata: { version: v.version, noteLength: note.length },
  });
  return getDocument(db, scope, doc.id, null);
}

export async function approveDocument(
  db: TenantDb,
  scope: Scope,
  id: string,
  opts: { confirmSelfApproval: boolean },
): Promise<Schemas['DocumentDetail']> {
  const doc = await loadDocument(db, scope, id, null);
  const v = await openVersion(db, scope, doc);
  if (v.approvedAt || !v.submittedAt || !v.submittedById) {
    throw conflict('not_in_review', 'Only a submitted draft can be approved');
  }
  const self = v.submittedById === scope.userId;
  if (self) {
    const approvers = await approverCount(db, scope.tenantId);
    if (approvers > 1) {
      throw conflict(
        'approver_must_differ',
        'Another administrator or privacy officer must approve what you submitted',
      );
    }
    if (!opts.confirmSelfApproval) {
      throw conflict(
        'self_approval_unconfirmed',
        'You are the only approver in this workspace: confirm that you approve your own submission',
      );
    }
  }
  const data: Prisma.DocumentVersionUncheckedUpdateInput = {
    approvedAt: scope.now,
    approvedById: scope.userId,
    selfApproved: self,
  };
  const content = contentOf(v.content);
  if (content) {
    const body = fillPlaceholders(
      content.draft_body,
      recordValues(v.version, v.effectiveAt, doc.reviewDueAt, scope.now),
    );
    data.content = asJson({ ...content, body });
    data.contentHash = sha256Hex(body);
  } else if (v.fileObject?.scanStatus !== 'CLEAN') {
    throw conflict('file_not_scanned', 'The file can be approved once its malware scan has passed');
  }
  await db.documentVersion.update({
    where: { tenantId_id: { tenantId: scope.tenantId, id: v.id } },
    data,
  });
  await db.document.update({
    where: { tenantId_id: { tenantId: scope.tenantId, id: doc.id } },
    data: { status: 'APPROVED' },
  });
  await scope.effects.audit(db, {
    action: 'document.approved',
    targetType: 'document',
    targetId: doc.id,
    metadata: { version: v.version, selfApproved: self },
  });
  return getDocument(db, scope, doc.id, null);
}

export async function publishDocument(
  db: TenantDb,
  scope: Scope,
  id: string,
): Promise<Schemas['DocumentDetail']> {
  const doc = await loadDocument(db, scope, id, null);
  const v = await openVersion(db, scope, doc);
  if (!v.approvedAt || v.publishedAt) {
    throw conflict('not_approved', 'Only an approved, unpublished version can be published');
  }
  await db.documentVersion.update({
    where: { tenantId_id: { tenantId: scope.tenantId, id: v.id } },
    data: { publishedAt: scope.now, publishedById: scope.userId },
  });
  await db.document.update({
    where: { tenantId_id: { tenantId: scope.tenantId, id: doc.id } },
    data: { status: 'PUBLISHED' },
  });
  await scope.effects.audit(db, {
    action: 'document.published',
    targetType: 'document',
    targetId: doc.id,
    metadata: { version: v.version },
  });
  return getDocument(db, scope, doc.id, null);
}

/** Final: an archived document keeps its history but takes no new version, edit or link. */
export async function archiveDocument(
  db: TenantDb,
  scope: Scope,
  id: string,
): Promise<Schemas['DocumentDetail']> {
  const doc = await loadDocument(db, scope, id, null);
  await lockKey(db, `document:${doc.id}`);
  if (doc.status === 'ARCHIVED')
    throw conflict('document_archived', 'The document is already archived');
  await db.document.update({
    where: { tenantId_id: { tenantId: scope.tenantId, id: doc.id } },
    data: { status: 'ARCHIVED' },
  });
  await scope.effects.audit(db, {
    action: 'document.archived',
    targetType: 'document',
    targetId: doc.id,
    metadata: { fromStatus: doc.status },
  });
  return getDocument(db, scope, doc.id, null);
}

// ---- Control links -------------------------------------------------------------------------------

/**
 * Replaces the document's control links. Records the relationship only: no control status changes, no
 * status event is written and no evidence is created. The response says so in `note`.
 */
export async function setDocumentControls(
  db: TenantDb,
  scope: Scope,
  id: string,
  controlIds: string[],
  restrictToUserId: string | null,
): Promise<Schemas['DocumentDetail']> {
  const doc = await loadDocument(db, scope, id, restrictToUserId);
  if (doc.status === 'ARCHIVED') throw conflict('document_archived', 'The document is archived');
  const wanted = [...new Set(controlIds)];
  if (wanted.some((c) => !isUuid(c))) throw invalid('invalid_control', 'Unknown control');
  const found = await db.control.findMany({
    where: { tenantId: scope.tenantId, id: { in: wanted } },
    select: { id: true },
  });
  // Another tenant's id is simply not found (RLS); say "unknown", never "forbidden".
  if (found.length !== wanted.length) throw invalid('invalid_control', 'Unknown control');
  const existing = await db.documentControl.findMany({
    where: { tenantId: scope.tenantId, documentId: doc.id },
    select: { controlId: true },
  });
  const have = new Set(existing.map((e) => e.controlId));
  const add = wanted.filter((c) => !have.has(c));
  const remove = [...have].filter((c) => !wanted.includes(c));
  if (remove.length > 0) {
    await db.documentControl.deleteMany({
      where: { tenantId: scope.tenantId, documentId: doc.id, controlId: { in: remove } },
    });
  }
  if (add.length > 0) {
    await db.documentControl.createMany({
      data: add.map((controlId) => ({ tenantId: scope.tenantId, documentId: doc.id, controlId })),
      skipDuplicates: true,
    });
  }
  await scope.effects.audit(db, {
    action: 'document.controls_linked',
    targetType: 'document',
    targetId: doc.id,
    metadata: { added: add.length, removed: remove.length, total: wanted.length },
  });
  return getDocument(db, scope, doc.id, restrictToUserId);
}

// ---- Files and exports ---------------------------------------------------------------------------

/** The stored original of an uploaded version, for a signed download. Only a CLEAN file is ever handed out. */
export async function versionFile(
  db: TenantDb,
  scope: Scope,
  id: string,
  versionNo: number,
  restrictToUserId: string | null,
): Promise<{ bucket: string; objectKey: string; fileName: string; version: number }> {
  const doc = await loadDocument(db, scope, id, restrictToUserId);
  const v = await db.documentVersion.findFirst({
    where: { tenantId: scope.tenantId, documentId: doc.id, version: versionNo },
    select: VERSION_SELECT,
  });
  if (!v || !v.fileObject) throw notFound();
  if (v.fileObject.scanStatus !== 'CLEAN' || v.contentHash === '') {
    throw conflict(
      'file_not_scanned',
      'The file can be downloaded once its malware scan has passed',
    );
  }
  return {
    bucket: v.fileObject.bucket,
    objectKey: v.fileObject.objectKey,
    fileName: v.fileObject.displayName,
    version: v.version,
  };
}

export type DocumentExportFormat = 'PDF' | 'MARKDOWN';

const exportView = (row: {
  id: string;
  format: string;
  status: string;
  parameters: Prisma.JsonValue;
  createdAt: Date;
  generatedAt: Date | null;
  errorCode: string | null;
  requestedById: string;
}): Schemas['DocumentExport'] => {
  const p = (row.parameters ?? {}) as { version?: number };
  return {
    id: row.id,
    format: row.format as DocumentExportFormat,
    status: row.status as Schemas['JobStatus'],
    version: typeof p.version === 'number' ? p.version : 0,
    requested_by_id: row.requestedById,
    requested_at: row.createdAt.toISOString(),
    generated_at: iso(row.generatedAt),
    error_code: row.errorCode,
  };
};

/** At most this many exports of one workspace may wait or run at once (shared with reports). */
export const MAX_EXPORTS_IN_PROGRESS = 5;

/**
 * Queues a PDF or Markdown export of an approved version (default: the newest approved one) as a report
 * job, so the reports worker renders, stores and hashes it. An uploaded file is downloaded as it is instead.
 */
export async function requestDocumentExport(
  db: TenantDb,
  scope: Scope,
  id: string,
  input: { format: DocumentExportFormat; version?: number | undefined },
  restrictToUserId: string | null,
): Promise<Schemas['DocumentExport']> {
  const doc = await loadDocument(db, scope, id, restrictToUserId);
  const v = await db.documentVersion.findFirst({
    where: {
      tenantId: scope.tenantId,
      documentId: doc.id,
      approvedAt: { not: null },
      ...(input.version !== undefined ? { version: input.version } : {}),
    },
    orderBy: { version: 'desc' },
    select: { version: true, content: true },
  });
  if (!v) throw conflict('no_approved_version', 'Only an approved version can be exported');
  if (!contentOf(v.content)) {
    throw conflict(
      'export_not_available',
      'This version is an uploaded file: download the original',
    );
  }
  await lockKey(db, `reports:${scope.tenantId}`);
  const inProgress = await db.reportSnapshot.count({
    where: { tenantId: scope.tenantId, status: { in: ['QUEUED', 'RUNNING'] } },
  });
  if (inProgress >= MAX_EXPORTS_IN_PROGRESS) {
    throw conflict(
      'too_many_reports_in_progress',
      'Wait for the exports already running to finish',
    );
  }
  const row = await db.reportSnapshot.create({
    data: {
      tenantId: scope.tenantId,
      reportType: 'DOCUMENT',
      format: input.format,
      status: 'QUEUED',
      parameters: { document_id: doc.id, version: v.version },
      requestedById: scope.userId,
    },
    select: {
      id: true,
      format: true,
      status: true,
      parameters: true,
      createdAt: true,
      generatedAt: true,
      errorCode: true,
      requestedById: true,
    },
  });
  await scope.effects.audit(db, {
    action: 'document.export_requested',
    targetType: 'document',
    targetId: doc.id,
    metadata: { reportId: row.id, format: input.format, version: v.version },
  });
  await scope.effects.emit(db, {
    type: 'report.requested',
    aggregateType: 'report_snapshot',
    aggregateId: row.id,
    data: {
      report_id: row.id,
      report_type: input.format === 'PDF' ? 'DOCUMENT_PDF' : 'DOCUMENT_MARKDOWN',
      format: input.format,
    },
  });
  return exportView(row);
}

/** One export of this document, with its stored file once it SUCCEEDED. */
export async function getDocumentExport(
  db: TenantDb,
  scope: Scope,
  id: string,
  exportId: string,
  restrictToUserId: string | null,
): Promise<{
  view: Schemas['DocumentExport'];
  file: { bucket: string; objectKey: string; fileName: string } | null;
}> {
  const doc = await loadDocument(db, scope, id, restrictToUserId);
  if (!isUuid(exportId)) throw notFound();
  const row = await db.reportSnapshot.findFirst({
    where: {
      id: exportId,
      tenantId: scope.tenantId,
      reportType: 'DOCUMENT',
      parameters: { path: ['document_id'], equals: doc.id },
    },
    select: {
      id: true,
      format: true,
      status: true,
      parameters: true,
      createdAt: true,
      generatedAt: true,
      errorCode: true,
      requestedById: true,
      fileObject: { select: { bucket: true, objectKey: true, displayName: true } },
    },
  });
  if (!row) throw notFound();
  return {
    view: exportView(row),
    file:
      row.status === 'SUCCEEDED' && row.fileObject
        ? {
            bucket: row.fileObject.bucket,
            objectKey: row.fileObject.objectKey,
            fileName: row.fileObject.displayName,
          }
        : null,
  };
}

export type { Block };
