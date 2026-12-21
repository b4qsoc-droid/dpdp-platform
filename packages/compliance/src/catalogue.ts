/**
 * Catalogue import and lifecycle (platform staff, M01 console). Runs as dpdp_platform, which may write
 * the catalogue tables and nothing else. The platform stores what the GRC owner supplies and never
 * authors or rewords any of it (CLAUDE.md rule 8).
 *
 *   import  -> DRAFT (content can still be deleted with the version)
 *   publish -> APPROVED: content is frozen by triggers (migrations 0002 and 20261220090000), the version
 *              can only move on to RETIRED
 *   retire  -> RETIRED: new assessments cannot pin it, existing ones keep it
 */
import type { PlatformDb, Prisma, TenantDb } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import { ComplianceError, conflict, notFound } from './errors.js';
import { controlConditionKeys, controlRule, type CatalogueDocument } from './format.js';
import { iso } from './common.js';

type Reader = Pick<PlatformDb, 'catalogueVersion'> | Pick<TenantDb, 'catalogueVersion'>;

const SUMMARY_SELECT = {
  id: true,
  version: true,
  status: true,
  legalSourceNote: true,
  effectiveAt: true,
  approvedAt: true,
  createdAt: true,
  framework: { select: { code: true, name: true } },
  _count: {
    select: { applicabilityQuestions: true, requirements: true, controlDefinitions: true },
  },
} satisfies Prisma.CatalogueVersionSelect;

type SummaryRow = Prisma.CatalogueVersionGetPayload<{ select: typeof SUMMARY_SELECT }>;

export function catalogueSummary(row: SummaryRow): Schemas['CatalogueVersionSummary'] {
  return {
    id: row.id,
    framework_code: row.framework.code,
    framework_name: row.framework.name,
    version: row.version,
    status: row.status,
    legal_source_note: row.legalSourceNote,
    effective_at: iso(row.effectiveAt),
    approved_at: iso(row.approvedAt),
    created_at: row.createdAt.toISOString(),
    counts: {
      questions: row._count.applicabilityQuestions,
      requirements: row._count.requirements,
      controls: row._count.controlDefinitions,
    },
  };
}

export async function listCatalogueVersions(
  db: Reader,
  statuses?: Array<'DRAFT' | 'APPROVED' | 'RETIRED'>,
): Promise<Schemas['CatalogueVersionList']> {
  const rows = await (db as Pick<PlatformDb, 'catalogueVersion'>).catalogueVersion.findMany({
    where: statuses ? { status: { in: statuses } } : {},
    select: SUMMARY_SELECT,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 200,
  });
  return { data: rows.map(catalogueSummary) };
}

export async function getCatalogueVersion(
  db: PlatformDb,
  id: string,
): Promise<Schemas['CatalogueVersionSummary']> {
  const row = await db.catalogueVersion.findUnique({ where: { id }, select: SUMMARY_SELECT });
  if (!row) throw notFound();
  return catalogueSummary(row);
}

/** Who published each version (staff views only): one users lookup for the whole list. */
async function approversOf(
  db: PlatformDb,
  ids: Array<string | null>,
): Promise<Map<string, string | null>> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map();
  const users = await db.user.findMany({
    where: { id: { in: wanted } },
    select: { id: true, email: true },
  });
  const email = new Map(users.map((u) => [u.id, u.email]));
  return new Map(wanted.map((id) => [id, email.get(id) ?? null]));
}

const ADMIN_SELECT = {
  ...SUMMARY_SELECT,
  approvedById: true,
} satisfies Prisma.CatalogueVersionSelect;
type AdminRow = Prisma.CatalogueVersionGetPayload<{ select: typeof ADMIN_SELECT }>;

function adminVersion(
  row: AdminRow,
  approvers: Map<string, string | null>,
): Schemas['AdminCatalogueVersion'] {
  return {
    ...catalogueSummary(row),
    approved_by: row.approvedById
      ? { id: row.approvedById, email: approvers.get(row.approvedById) ?? null }
      : null,
  };
}

/** Every version, any status, with who published it: the platform console's list. */
export async function listAdminCatalogueVersions(
  db: PlatformDb,
): Promise<Schemas['AdminCatalogueVersionList']> {
  const rows = await db.catalogueVersion.findMany({
    select: ADMIN_SELECT,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 200,
  });
  const approvers = await approversOf(
    db,
    rows.map((r) => r.approvedById),
  );
  return { data: rows.map((r) => adminVersion(r, approvers)) };
}

export async function getAdminCatalogueVersion(
  db: PlatformDb,
  id: string,
): Promise<Schemas['AdminCatalogueVersion']> {
  const row = await db.catalogueVersion.findUnique({ where: { id }, select: ADMIN_SELECT });
  if (!row) throw notFound();
  return adminVersion(row, await approversOf(db, [row.approvedById]));
}

type Content = Schemas['CatalogueVersionContent'];

/**
 * Everything a version holds, in import order and with the document's own keys, for review in the
 * console. Read-only; the text is returned exactly as stored.
 */
export async function getCatalogueContent(db: PlatformDb, id: string): Promise<Content> {
  const version = await getAdminCatalogueVersion(db, id);
  // One transaction, so one query at a time.
  const questions = await db.applicabilityQuestion.findMany({
    where: { catalogueVersionId: id },
    orderBy: [{ sortOrder: 'asc' }, { key: 'asc' }],
  });
  const requirements = await db.requirement.findMany({
    where: { catalogueVersionId: id },
    orderBy: [{ sortOrder: 'asc' }, { reference: 'asc' }],
  });
  const controls = await db.controlDefinition.findMany({
    where: { catalogueVersionId: id },
    orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
    include: {
      requirementLinks: {
        select: { requirement: { select: { reference: true, sortOrder: true } } },
      },
    },
  });
  return {
    version,
    questions: questions.map((q) => ({
      key: q.key,
      text: q.text,
      help_text: q.helpText,
      answer_type: q.answerType,
      options: (q.options as Content['questions'][number]['options']) ?? null,
    })),
    requirements: requirements.map((r) => ({
      reference: r.reference,
      title: r.title,
      summary: r.summary,
      source_citation: r.sourceCitation,
      effective_at: iso(r.effectiveAt),
      is_mandatory: r.isMandatory,
    })),
    controls: controls.map((c) => ({
      code: c.code,
      title: c.title,
      description: c.description,
      category: c.category,
      is_mandatory: c.isMandatory,
      requirements: c.requirementLinks
        .map((l) => l.requirement)
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((r) => r.reference),
      evidence_criteria: (
        c.evidenceCriteria as Array<{
          criterion: string;
          evidenceType: Content['controls'][number]['evidence_criteria'][number]['evidence_type'];
        }>
      ).map((e) => ({ criterion: e.criterion, evidence_type: e.evidenceType })),
      rule6_clause: (c.rule6Clause as Content['controls'][number]['rule6_clause']) ?? null,
      review_interval_days: c.reviewIntervalDays,
      applies_when: (c.applicabilityRule as Content['controls'][number]['applies_when']) ?? null,
    })),
  };
}

/** Stores a validated document as a DRAFT version. All or nothing (the caller's transaction). */
export async function importCatalogue(
  db: PlatformDb,
  doc: CatalogueDocument,
): Promise<Schemas['CatalogueVersionSummary']> {
  let framework = await db.regulatoryFramework.findUnique({ where: { code: doc.framework.code } });
  if (framework && framework.name !== doc.framework.name) {
    throw conflict(
      'framework_name_mismatch',
      'A framework with this code exists under a different name',
    );
  }
  framework ??= await db.regulatoryFramework.create({
    data: { code: doc.framework.code, name: doc.framework.name },
  });
  const existing = await db.catalogueVersion.findUnique({
    where: { frameworkId_version: { frameworkId: framework.id, version: doc.version } },
    select: { id: true },
  });
  if (existing) {
    throw conflict(
      'version_exists',
      'This framework already has a catalogue version with that label',
    );
  }
  const version = await db.catalogueVersion.create({
    data: {
      frameworkId: framework.id,
      version: doc.version,
      status: 'DRAFT',
      legalSourceNote: doc.legal_source_note,
      effectiveAt: doc.effective_at ? new Date(doc.effective_at) : null,
    },
    select: { id: true },
  });

  await db.applicabilityQuestion.createMany({
    data: doc.questions.map((q, i) => ({
      catalogueVersionId: version.id,
      key: q.key,
      text: q.text,
      helpText: q.help_text ?? null,
      answerType: q.answer_type,
      options: q.options ?? undefined,
      sortOrder: i,
    })),
  });
  await db.requirement.createMany({
    data: doc.requirements.map((r, i) => ({
      catalogueVersionId: version.id,
      reference: r.reference,
      title: r.title,
      summary: r.summary,
      sourceCitation: r.source_citation,
      effectiveAt: r.effective_at ? new Date(r.effective_at) : null,
      conditionKeys: [],
      isMandatory: r.is_mandatory,
      sortOrder: i,
    })),
  });
  await db.controlDefinition.createMany({
    data: doc.controls.map((c, i) => ({
      catalogueVersionId: version.id,
      code: c.code,
      title: c.title,
      description: c.description,
      category: c.category,
      evidenceCriteria: c.evidence_criteria.map((e) => ({
        criterion: e.criterion,
        evidenceType: e.evidence_type,
      })),
      conditionKeys: controlConditionKeys(c),
      isMandatory: c.is_mandatory,
      reviewIntervalDays: c.review_interval_days ?? null,
      sortOrder: i,
      rule6Clause: c.rule6_clause ?? null,
      applicabilityRule: (controlRule(c) as Prisma.InputJsonValue | null) ?? undefined,
    })),
  });
  const requirements = await db.requirement.findMany({
    where: { catalogueVersionId: version.id },
    select: { id: true, reference: true },
  });
  const controls = await db.controlDefinition.findMany({
    where: { catalogueVersionId: version.id },
    select: { id: true, code: true },
  });
  const reqId = new Map(requirements.map((r) => [r.reference, r.id]));
  const ctlId = new Map(controls.map((c) => [c.code, c.id]));
  await db.controlDefinitionRequirement.createMany({
    data: doc.controls.flatMap((c) =>
      c.requirements.map((ref) => ({
        controlDefinitionId: ctlId.get(c.code)!,
        requirementId: reqId.get(ref)!,
      })),
    ),
  });
  return getCatalogueVersion(db, version.id);
}

/** DRAFT -> APPROVED. Records who approved it and when; the content is frozen from here on. */
export async function publishCatalogue(
  db: PlatformDb,
  id: string,
  approvedById: string,
  now: Date,
): Promise<Schemas['CatalogueVersionSummary']> {
  const row = await db.catalogueVersion.findUnique({ where: { id }, select: SUMMARY_SELECT });
  if (!row) throw notFound();
  if (row.status !== 'DRAFT') {
    throw conflict(
      'not_draft',
      `Only a DRAFT version can be published (this one is ${row.status})`,
    );
  }
  if (row._count.controlDefinitions === 0 || row._count.requirements === 0) {
    throw conflict('empty_catalogue', 'A catalogue version needs requirements and controls');
  }
  const done = await db.catalogueVersion.updateMany({
    where: { id, status: 'DRAFT' },
    data: { status: 'APPROVED', approvedById, approvedAt: now },
  });
  if (done.count !== 1) throw conflict('not_draft', 'The version is no longer a DRAFT');
  return getCatalogueVersion(db, id);
}

export async function retireCatalogue(
  db: PlatformDb,
  id: string,
): Promise<Schemas['CatalogueVersionSummary']> {
  const row = await db.catalogueVersion.findUnique({ where: { id }, select: { status: true } });
  if (!row) throw notFound();
  if (row.status !== 'APPROVED') {
    throw conflict(
      'not_approved',
      `Only an APPROVED version can be retired (this one is ${row.status})`,
    );
  }
  const done = await db.catalogueVersion.updateMany({
    where: { id, status: 'APPROVED' },
    data: { status: 'RETIRED' },
  });
  if (done.count !== 1) throw conflict('not_approved', 'The version is no longer APPROVED');
  return getCatalogueVersion(db, id);
}

export async function deleteDraftCatalogue(db: PlatformDb, id: string): Promise<void> {
  const row = await db.catalogueVersion.findUnique({ where: { id }, select: { status: true } });
  if (!row) throw notFound();
  if (row.status !== 'DRAFT') {
    throw conflict('not_draft', `Only a DRAFT version can be deleted (this one is ${row.status})`);
  }
  // The links go first, while their control still exists: the content guard looks the version up
  // through the control, so a cascading delete of the links would see no version and refuse.
  await db.controlDefinitionRequirement.deleteMany({
    where: { controlDefinition: { catalogueVersionId: id } },
  });
  await db.controlDefinition.deleteMany({ where: { catalogueVersionId: id } });
  await db.requirement.deleteMany({ where: { catalogueVersionId: id } });
  await db.applicabilityQuestion.deleteMany({ where: { catalogueVersionId: id } });
  await db.catalogueVersion.delete({ where: { id } });
}

export { ComplianceError };
