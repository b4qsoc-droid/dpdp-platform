/**
 * The platform template library (M28), run by platform staff as dpdp_platform. The platform stores the
 * Markdown the GRC owner supplies and never writes or rewords any of it (CLAUDE.md rule 8).
 *
 *   import  -> a DRAFT version (version = previous + 1). The template's title, category and description
 *              are taken from the import; its control mapping is kept unless the import names one.
 *   approve -> APPROVED, only with the GRC owner's approval confirmed. From then on the version is frozen
 *              by the database (app_guard_approved_version; CHECK ck_template_version_approval).
 *   retire  -> RETIRED: no new drafts start from it; documents generated from it keep their link.
 *   delete  -> only a DRAFT.
 *
 * The control mapping (template -> control definition codes) is metadata, not content: it can change
 * without a new version. It only suggests which controls a generated document may support; linking a
 * document to a control never verifies the control.
 */
import type { PlatformDb, Prisma, TenantDb } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import { z } from 'zod';
import { iso } from '../common.js';
import { conflict, notFound } from '../errors.js';
import { MAX_MARKDOWN_LENGTH } from './markdown.js';
import { PLACEHOLDERS, isPlaceholder, markersIn, sha256Hex } from './placeholders.js';

export class TemplateFormatError extends Error {
  constructor(readonly issues: { path: string; message: string }[]) {
    super('The template has problems; nothing was stored');
    this.name = 'TemplateFormatError';
  }
}

const CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const noControl = /^(?:[^\p{Cc}]|[\n\r\t])*$/u;
const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{C}]+$/u, 'control characters are not allowed');

export const templateImportSchema = z.strictObject({
  code: z.string().regex(CODE, 'letters, digits, dot, dash or underscore (1-64)'),
  title: line(200),
  category: line(80),
  description: z.string().trim().max(2000).regex(noControl).nullable().optional(),
  control_codes: z.array(z.string().regex(CODE, 'not a control code')).max(100).optional(),
  body: z
    .string()
    .min(1)
    .max(MAX_MARKDOWN_LENGTH)
    .regex(noControl, 'control characters are not allowed'),
});
export type TemplateImport = z.infer<typeof templateImportSchema>;

/** Validates an import. Throws TemplateFormatError listing every problem. */
export function parseTemplateImport(input: unknown): TemplateImport {
  const parsed = templateImportSchema.safeParse(input);
  const issues: { path: string; message: string }[] = parsed.success
    ? []
    : parsed.error.issues.map((i) => ({ path: i.path.join('.') || '(root)', message: i.message }));
  const body =
    typeof (input as { body?: unknown })?.body === 'string' ? (input as { body: string }).body : '';
  for (const raw of body.match(/\{\{[^{}]*\}\}/g) ?? []) {
    const name = /^\{\{\s*([A-Za-z0-9_.-]*)\s*\}\}$/.exec(raw)?.[1];
    if (name === undefined) {
      issues.push({ path: 'body', message: `malformed placeholder ${raw.slice(0, 60)}` });
    }
  }
  // Braces left over once every {{…}} pair is removed are an unclosed or stray marker (a typo that
  // would otherwise reach a published document verbatim).
  const stray = body.replace(/\{\{[^{}]*\}\}/g, '').match(/\{\{|\}\}/g)?.length ?? 0;
  if (stray > 0) {
    issues.push({
      path: 'body',
      message: `${stray} unmatched placeholder brace(s) ("{{" or "}}")`,
    });
  }
  for (const name of markersIn(body)) {
    if (!isPlaceholder(name)) {
      issues.push({
        path: 'body',
        message: `unknown placeholder {{${name.slice(0, 40)}}}; allowed: ${PLACEHOLDERS.join(', ')}`,
      });
    }
  }
  if (body.trim() === '' && parsed.success) issues.push({ path: 'body', message: 'is empty' });
  if (issues.length > 0 || !parsed.success) throw new TemplateFormatError(issues);
  return {
    ...parsed.data,
    control_codes: [...new Set(parsed.data.control_codes ?? [])],
  };
}

export interface TemplateContent {
  format: 'markdown';
  body: string;
  placeholders: string[];
}

export const templateContentOf = (raw: Prisma.JsonValue): TemplateContent => {
  const c = raw as Partial<TemplateContent> | null;
  return {
    format: 'markdown',
    body: typeof c?.body === 'string' ? c.body : '',
    placeholders: Array.isArray(c?.placeholders)
      ? c.placeholders.filter((p) => typeof p === 'string')
      : [],
  };
};

const VERSION_SELECT = {
  id: true,
  templateId: true,
  version: true,
  status: true,
  content: true,
  contentHash: true,
  approvedAt: true,
  approvedById: true,
  createdAt: true,
} satisfies Prisma.TemplateVersionSelect;
type VersionRow = Prisma.TemplateVersionGetPayload<{ select: typeof VERSION_SELECT }>;

function versionSummary(row: VersionRow): Schemas['TemplateVersionSummary'] {
  return {
    id: row.id,
    template_id: row.templateId,
    version: row.version,
    status: row.status,
    content_hash: row.contentHash,
    placeholders: templateContentOf(row.content).placeholders,
    approved_at: iso(row.approvedAt),
    approved_by_id: row.approvedById,
    created_at: row.createdAt.toISOString(),
  };
}

const TEMPLATE_SELECT = {
  id: true,
  code: true,
  title: true,
  category: true,
  description: true,
  controlCodes: true,
  createdAt: true,
  versions: { select: VERSION_SELECT, orderBy: { version: 'desc' } },
} satisfies Prisma.TemplateSelect;
type TemplateRow = Prisma.TemplateGetPayload<{ select: typeof TEMPLATE_SELECT }>;

function templateSummary(row: TemplateRow): Schemas['Template'] {
  return {
    id: row.id,
    code: row.code,
    title: row.title,
    category: row.category,
    description: row.description,
    control_codes: row.controlCodes,
    created_at: row.createdAt.toISOString(),
    versions: row.versions.map(versionSummary),
  };
}

export async function listTemplates(db: PlatformDb): Promise<Schemas['TemplateList']> {
  const rows = await db.template.findMany({
    select: TEMPLATE_SELECT,
    orderBy: [{ code: 'asc' }],
    take: 500,
  });
  return { data: rows.map(templateSummary) };
}

export async function getTemplateVersion(
  db: PlatformDb,
  id: string,
): Promise<Schemas['TemplateVersionDetail']> {
  const row = await db.templateVersion.findUnique({
    where: { id },
    select: { ...VERSION_SELECT, template: { select: { code: true, title: true } } },
  });
  if (!row) throw notFound();
  return {
    ...versionSummary(row),
    template_code: row.template.code,
    template_title: row.template.title,
    body: templateContentOf(row.content).body,
  };
}

/** Stores an import as a new DRAFT version (the caller's transaction makes it all or nothing). */
export async function importTemplateVersion(
  db: PlatformDb,
  doc: TemplateImport,
): Promise<{ template: Schemas['Template']; version: Schemas['TemplateVersionSummary'] }> {
  const placeholders = markersIn(doc.body);
  let template = await db.template.findUnique({ where: { code: doc.code }, select: { id: true } });
  if (template) {
    await db.template.update({
      where: { id: template.id },
      data: {
        title: doc.title,
        category: doc.category,
        description: doc.description ?? null,
        ...(doc.control_codes && doc.control_codes.length > 0
          ? { controlCodes: doc.control_codes }
          : {}),
      },
    });
  } else {
    template = await db.template.create({
      data: {
        code: doc.code,
        title: doc.title,
        category: doc.category,
        description: doc.description ?? null,
        controlCodes: doc.control_codes ?? [],
      },
      select: { id: true },
    });
  }
  // Serialise imports of one template so two cannot take the same version number.
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`template:${template.id}`}, 0))`;
  const last = await db.templateVersion.findFirst({
    where: { templateId: template.id },
    orderBy: { version: 'desc' },
    select: { version: true },
  });
  const content: TemplateContent = { format: 'markdown', body: doc.body, placeholders };
  const version = await db.templateVersion.create({
    data: {
      templateId: template.id,
      version: (last?.version ?? 0) + 1,
      status: 'DRAFT',
      content: content as unknown as Prisma.InputJsonValue,
      contentHash: sha256Hex(doc.body),
    },
    select: VERSION_SELECT,
  });
  const row = await db.template.findUniqueOrThrow({
    where: { id: template.id },
    select: TEMPLATE_SELECT,
  });
  return { template: templateSummary(row), version: versionSummary(version) };
}

/** DRAFT -> APPROVED. The caller has checked the GRC owner's approval confirmation. */
export async function approveTemplateVersion(
  db: PlatformDb,
  id: string,
  approvedById: string,
  now: Date,
): Promise<Schemas['TemplateVersionSummary']> {
  const row = await db.templateVersion.findUnique({ where: { id }, select: VERSION_SELECT });
  if (!row) throw notFound();
  if (row.status !== 'DRAFT') {
    throw conflict('not_draft', `Only a DRAFT version can be approved (this one is ${row.status})`);
  }
  const done = await db.templateVersion.updateMany({
    where: { id, status: 'DRAFT' },
    data: { status: 'APPROVED', approvedById, approvedAt: now },
  });
  if (done.count !== 1) throw conflict('not_draft', 'The version is no longer a DRAFT');
  return versionSummary(
    await db.templateVersion.findUniqueOrThrow({ where: { id }, select: VERSION_SELECT }),
  );
}

export async function retireTemplateVersion(
  db: PlatformDb,
  id: string,
): Promise<Schemas['TemplateVersionSummary']> {
  const row = await db.templateVersion.findUnique({ where: { id }, select: { status: true } });
  if (!row) throw notFound();
  if (row.status !== 'APPROVED') {
    throw conflict(
      'not_approved',
      `Only an APPROVED version can be retired (this one is ${row.status})`,
    );
  }
  const done = await db.templateVersion.updateMany({
    where: { id, status: 'APPROVED' },
    data: { status: 'RETIRED' },
  });
  if (done.count !== 1) throw conflict('not_approved', 'The version is no longer APPROVED');
  return versionSummary(
    await db.templateVersion.findUniqueOrThrow({ where: { id }, select: VERSION_SELECT }),
  );
}

export async function deleteDraftTemplateVersion(db: PlatformDb, id: string): Promise<void> {
  const row = await db.templateVersion.findUnique({
    where: { id },
    select: { status: true, templateId: true },
  });
  if (!row) throw notFound();
  if (row.status !== 'DRAFT') {
    throw conflict('not_draft', `Only a DRAFT version can be deleted (this one is ${row.status})`);
  }
  await db.templateVersion.delete({ where: { id } });
}

/**
 * Sets the control definition codes a template supports. Codes that no APPROVED catalogue version
 * defines are stored (the catalogue may arrive later) and reported back as `unknown_codes`.
 */
export async function setTemplateControls(
  db: PlatformDb,
  templateId: string,
  codes: string[],
): Promise<Schemas['TemplateControlsResult']> {
  const template = await db.template.findUnique({
    where: { id: templateId },
    select: { id: true },
  });
  if (!template) throw notFound();
  const unique = [...new Set(codes)];
  await db.template.update({ where: { id: templateId }, data: { controlCodes: unique } });
  const known = await db.controlDefinition.findMany({
    where: { code: { in: unique }, catalogueVersion: { status: 'APPROVED' } },
    select: { code: true },
  });
  const knownSet = new Set(known.map((k) => k.code));
  const row = await db.template.findUniqueOrThrow({
    where: { id: templateId },
    select: TEMPLATE_SELECT,
  });
  return { template: templateSummary(row), unknown_codes: unique.filter((c) => !knownSet.has(c)) };
}

// ---- Tenant side: the approved library -------------------------------------------------------------

/** Templates with an APPROVED version, each with its newest approved version (what a draft starts from). */
export async function listApprovedTemplates(
  db: TenantDb,
): Promise<Schemas['ApprovedTemplateList']> {
  const rows = await db.template.findMany({
    where: { versions: { some: { status: 'APPROVED' } } },
    select: {
      id: true,
      code: true,
      title: true,
      category: true,
      description: true,
      controlCodes: true,
      versions: {
        where: { status: 'APPROVED' },
        orderBy: { version: 'desc' },
        take: 1,
        select: VERSION_SELECT,
      },
    },
    orderBy: { code: 'asc' },
    take: 500,
  });
  return {
    data: rows.flatMap((r) => {
      const v = r.versions[0];
      if (!v) return [];
      return [
        {
          id: r.id,
          code: r.code,
          title: r.title,
          category: r.category,
          description: r.description,
          control_codes: r.controlCodes,
          version: versionSummary(v),
        },
      ];
    }),
  };
}

export const latestApprovedVersion = (db: TenantDb, templateId: string) =>
  db.templateVersion.findFirst({
    where: { templateId, status: 'APPROVED' },
    orderBy: { version: 'desc' },
    select: {
      id: true,
      version: true,
      content: true,
      contentHash: true,
      template: {
        select: { id: true, code: true, title: true, category: true, controlCodes: true },
      },
    },
  });
