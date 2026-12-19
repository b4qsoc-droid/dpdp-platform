/**
 * Report content (M34). Reads the data a report needs inside the caller's tenant transaction and returns
 * the finished text (CSV) or HTML (for the PDF). Every report starts with the same facts: workspace,
 * generation time in UTC and catalogue version. The data is exactly what the requesting role could already
 * read on screen: ids stand in for people (no names or emails are exported), and the audit trail carries
 * ids, enum values and hashes only because that is all the ledger holds.
 */
import type { TenantDb } from '@dpdp/database';
import { resolveAssessment } from '../assessments.js';
import { SYSTEM_USER_ID, type Scope } from '../common.js';
import { lapsedVerified } from '../controls.js';
import { ComplianceError } from '../errors.js';
import { READINESS_LABEL } from '../readiness.js';
import { createSnapshot } from '../readiness-service.js';
import { toCsv, type CsvCell } from './csv.js';
import { readinessHtml } from './readiness-html.js';
import type { ReportMeta } from './html.js';
import { EXPORT_MAX_ROWS, REPORT_KIND_INFO, type ReportKind } from './types.js';

export interface ReportRequestParams {
  from: string | null;
  to: string | null;
  assessmentId: string | null;
}

export type BuiltContent =
  | { kind: 'csv'; text: string; rowCount: number }
  | { kind: 'html'; html: string }
  /** UTF-8 text stored as it is (a document's Markdown). */
  | { kind: 'text'; text: string };

export interface BuiltReport {
  content: BuiltContent;
  /** Shown with the report and stored on the snapshot. */
  limitations: string;
  /** Download name, when the builder knows a better one than `<slug>-<date>.<ext>`. */
  fileName?: string;
}

const AUDIT_PAGE = 2000;

async function catalogueLabel(db: TenantDb, tenantId: string, assessmentId: string | null) {
  const assessment = await resolveAssessment(db, tenantId, assessmentId);
  if (!assessment) return { assessment: null, label: 'none (no assessment yet)' };
  const v = assessment.catalogueVersion;
  return { assessment, label: `${v.framework.code} version ${v.version}` };
}

const metaRows = (title: string, meta: ReportMeta, extra: CsvCell[][] = []): CsvCell[][] => [
  ['Report', title],
  ['Workspace', meta.workspaceName],
  ['Generated at (UTC)', meta.generatedAt.toISOString()],
  ['Catalogue version', meta.catalogue],
  ...extra,
  [],
];

async function readiness(
  db: TenantDb,
  scope: Scope,
  reportId: string,
  params: ReportRequestParams,
  meta: ReportMeta,
): Promise<BuiltReport> {
  // A real stored ReadinessResult, so the PDF can name the snapshot it came from.
  const r = await createSnapshot(db, { ...scope, userId: SYSTEM_USER_ID }, params.assessmentId, {
    triggerEventId: reportId,
  });
  return {
    content: {
      kind: 'html',
      html: readinessHtml(
        r,
        { ...meta, catalogue: `${r.catalogue.framework_code} version ${r.catalogue.version}` },
        r.snapshot_id,
      ),
    },
    limitations: [READINESS_LABEL, ...r.limitations.map((l) => l.message)].join('\n'),
  };
}

async function controlsRegister(
  db: TenantDb,
  scope: Scope,
  params: ReportRequestParams,
  meta: ReportMeta,
): Promise<BuiltReport> {
  const { assessment, label } = await catalogueLabel(db, scope.tenantId, params.assessmentId);
  if (!assessment)
    throw new ComplianceError('conflict', 'no_assessment', 'Start an assessment first');
  const rows = await db.control.findMany({
    where: { tenantId: scope.tenantId, assessmentId: assessment.id },
    select: {
      id: true,
      assessmentId: true,
      status: true,
      applicability: true,
      ownerUserId: true,
      gapDescription: true,
      naRationale: true,
      dueAt: true,
      verifiedAt: true,
      expiresAt: true,
      lastReviewedAt: true,
      controlDefinition: {
        select: { code: true, title: true, category: true, isMandatory: true, rule6Clause: true },
      },
    },
    orderBy: { id: 'asc' },
    take: EXPORT_MAX_ROWS + 1,
  });
  if (rows.length > EXPORT_MAX_ROWS)
    throw new ComplianceError('unprocessable', 'export_too_large', 'Too many rows');
  const lapsed = await lapsedVerified(db, scope, rows);
  const iso = (d: Date | null) => (d ? d.toISOString() : '');
  const lines: CsvCell[][] = [
    ...metaRows('Controls register', { ...meta, catalogue: label }, [
      ['Assessment', assessment.id],
      ['Note', 'A VERIFIED control whose evidence has lapsed is shown as EXPIRED.'],
    ]),
    [
      'control_code',
      'title',
      'category',
      'mandatory',
      'rule6_clause',
      'applicability',
      'status',
      'owner_user_id',
      'due_at',
      'verified_at',
      'expires_at',
      'last_reviewed_at',
      'gap_description',
      'not_applicable_rationale',
    ],
    ...rows.map((r) => [
      r.controlDefinition.code,
      r.controlDefinition.title,
      r.controlDefinition.category,
      r.controlDefinition.isMandatory,
      r.controlDefinition.rule6Clause,
      r.applicability,
      r.status === 'VERIFIED' && lapsed.has(r.id) ? 'EXPIRED' : r.status,
      r.ownerUserId,
      iso(r.dueAt),
      iso(r.verifiedAt),
      iso(r.expiresAt),
      iso(r.lastReviewedAt),
      r.gapDescription,
      r.naRationale,
    ]),
  ];
  return {
    content: { kind: 'csv', text: toCsv(lines), rowCount: rows.length },
    limitations:
      'People appear as user ids only. Statuses are as recorded in the workspace; this register is not a legal opinion.',
  };
}

async function tasks(
  db: TenantDb,
  scope: Scope,
  params: ReportRequestParams,
  meta: ReportMeta,
): Promise<BuiltReport> {
  const { label } = await catalogueLabel(db, scope.tenantId, params.assessmentId);
  const rows = await db.task.findMany({
    where: { tenantId: scope.tenantId },
    select: {
      id: true,
      title: true,
      description: true,
      status: true,
      priority: true,
      assigneeUserId: true,
      dueAt: true,
      createdAt: true,
      completedAt: true,
      control: { select: { controlDefinition: { select: { code: true } } } },
    },
    orderBy: { id: 'asc' },
    take: EXPORT_MAX_ROWS + 1,
  });
  if (rows.length > EXPORT_MAX_ROWS)
    throw new ComplianceError('unprocessable', 'export_too_large', 'Too many rows');
  const open = new Set(['OPEN', 'IN_PROGRESS', 'BLOCKED']);
  const lines: CsvCell[][] = [
    ...metaRows('Tasks', { ...meta, catalogue: label }),
    [
      'task_id',
      'title',
      'description',
      'status',
      'priority',
      'assignee_user_id',
      'control_code',
      'due_at',
      'overdue_at_generation',
      'created_at',
      'completed_at',
    ],
    ...rows.map((t) => [
      t.id,
      t.title,
      t.description,
      t.status,
      t.priority,
      t.assigneeUserId,
      t.control?.controlDefinition.code ?? '',
      t.dueAt ? t.dueAt.toISOString() : '',
      open.has(t.status) && t.dueAt !== null && t.dueAt < scope.now,
      t.createdAt.toISOString(),
      t.completedAt ? t.completedAt.toISOString() : '',
    ]),
  ];
  return {
    content: { kind: 'csv', text: toCsv(lines), rowCount: rows.length },
    limitations: 'People appear as user ids only. Completing a task never verifies a control.',
  };
}

async function auditTrail(
  db: TenantDb,
  scope: Scope,
  params: ReportRequestParams,
  meta: ReportMeta,
): Promise<BuiltReport> {
  if (!params.from || !params.to)
    throw new ComplianceError('validation', 'date_range_required', 'from and to are required');
  const from = new Date(params.from);
  const to = new Date(params.to);
  const lines: CsvCell[][] = [];
  let cursor = 0n;
  let count = 0;
  for (;;) {
    const page = await db.auditEvent.findMany({
      where: { tenantId: scope.tenantId, occurredAt: { gte: from, lt: to }, seq: { gt: cursor } },
      select: {
        seq: true,
        occurredAt: true,
        actorType: true,
        actorId: true,
        action: true,
        targetType: true,
        targetId: true,
        requestId: true,
        metadata: true,
        prevHash: true,
        hash: true,
      },
      orderBy: { seq: 'asc' },
      take: AUDIT_PAGE,
    });
    for (const e of page) {
      count += 1;
      if (count > EXPORT_MAX_ROWS)
        throw new ComplianceError('unprocessable', 'export_too_large', 'Too many rows');
      lines.push([
        e.seq.toString(),
        e.occurredAt.toISOString(),
        e.actorType,
        e.actorId,
        e.action,
        e.targetType,
        e.targetId,
        e.requestId,
        JSON.stringify(e.metadata),
        e.prevHash,
        e.hash,
      ]);
    }
    if (page.length < AUDIT_PAGE) break;
    cursor = page[page.length - 1]!.seq;
  }
  const out: CsvCell[][] = [
    ...metaRows('Audit trail export', { ...meta, catalogue: 'not applicable' }, [
      ['From (UTC, inclusive)', from.toISOString()],
      ['To (UTC, exclusive)', to.toISOString()],
      ['Events', count],
    ]),
    [
      'seq',
      'occurred_at',
      'actor_type',
      'actor_id',
      'action',
      'target_type',
      'target_id',
      'request_id',
      'metadata',
      'prev_hash',
      'hash',
    ],
    ...lines,
  ];
  return {
    content: { kind: 'csv', text: toCsv(out), rowCount: count },
    limitations:
      'Append-only, hash-chained ledger: prev_hash and hash let the chain be re-verified. Rows hold ids, enum values and counts only; IP and browser hashes are not exported.',
  };
}

export async function buildReport(
  db: TenantDb,
  scope: Scope,
  reportId: string,
  kind: ReportKind,
  params: ReportRequestParams,
  workspaceName: string,
): Promise<BuiltReport> {
  const meta: ReportMeta = { workspaceName, generatedAt: scope.now, catalogue: '' };
  switch (kind) {
    case 'READINESS':
      return readiness(db, scope, reportId, params, meta);
    case 'CONTROLS_REGISTER':
      return controlsRegister(db, scope, params, meta);
    case 'TASKS':
      return tasks(db, scope, params, meta);
    case 'AUDIT_TRAIL':
      return auditTrail(db, scope, params, meta);
  }
}

export const reportFileName = (kind: ReportKind, at: Date): string =>
  `${REPORT_KIND_INFO[kind].slug}-${at.toISOString().slice(0, 10)}.${REPORT_KIND_INFO[kind].extension}`;
