/**
 * Assessment (M27): a tenant pins an APPROVED catalogue version, answers its questionnaire, and the
 * engine derives which controls apply. All functions run inside the caller's withTenant transaction.
 *
 * Applicability is derived, never typed in:
 *   no rule                       -> APPLICABLE
 *   rule holds                    -> APPLICABLE
 *   rule cannot hold              -> NOT_APPLICABLE_PROPOSED (an approver confirms it, controls.ts)
 *   an answer is missing          -> UNDETERMINED (the control stays UNKNOWN; never "not applicable")
 */
import type { Prisma, TenantDb } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import { deriveApplicability, type ApplicabilityRule, type JsonValue } from './applicability.js';
import { iso, lockKey, pageOf, type Json, type PageArgs, type Scope } from './common.js';
import { catalogueSummary, listCatalogueVersions } from './catalogue.js';
import { conflict, invalid, notFound, unprocessable } from './errors.js';
import { checkAnswerShape } from './format.js';

export const OPEN_STATUSES = ['DRAFT', 'IN_PROGRESS', 'IN_REVIEW'] as const;

const ASSESSMENT_SELECT = {
  id: true,
  catalogueVersionId: true,
  type: true,
  status: true,
  title: true,
  version: true,
  startedAt: true,
  submittedAt: true,
  completedAt: true,
  catalogueVersion: {
    select: {
      id: true,
      version: true,
      effectiveAt: true,
      legalSourceNote: true,
      framework: { select: { code: true } },
    },
  },
} satisfies Prisma.AssessmentSelect;
type AssessmentRow = Prisma.AssessmentGetPayload<{ select: typeof ASSESSMENT_SELECT }>;

export async function assessmentView(
  db: TenantDb,
  tenantId: string,
  row: AssessmentRow,
): Promise<Schemas['Assessment']> {
  const [questions, answered, controls, undetermined] = await Promise.all([
    db.applicabilityQuestion.count({ where: { catalogueVersionId: row.catalogueVersionId } }),
    db.applicabilityAnswer.count({ where: { tenantId, assessmentId: row.id } }),
    db.control.count({ where: { tenantId, assessmentId: row.id } }),
    db.control.count({ where: { tenantId, assessmentId: row.id, applicability: 'UNDETERMINED' } }),
  ]);
  return {
    id: row.id,
    catalogue: {
      id: row.catalogueVersion.id,
      framework_code: row.catalogueVersion.framework.code,
      version: row.catalogueVersion.version,
      effective_at: iso(row.catalogueVersion.effectiveAt),
      legal_source_note: row.catalogueVersion.legalSourceNote,
    },
    type: 'DPDP_READINESS',
    status: row.status,
    title: row.title,
    version: row.version,
    started_at: row.startedAt.toISOString(),
    submitted_at: iso(row.submittedAt),
    completed_at: iso(row.completedAt),
    counts: { questions, answered, controls, undetermined_controls: undetermined },
  };
}

export async function listApprovedCatalogues(db: TenantDb) {
  return listCatalogueVersions(db, ['APPROVED']);
}

/** The assessment an endpoint without an id means: the latest version. Null when there is none. */
export async function resolveAssessment(db: TenantDb, tenantId: string, id: string | null) {
  const row = await db.assessment.findFirst({
    where: { tenantId, ...(id ? { id } : {}) },
    select: ASSESSMENT_SELECT,
    orderBy: { version: 'desc' },
  });
  if (id && !row) throw notFound();
  return row;
}

export async function requireAssessment(db: TenantDb, tenantId: string, id: string | null) {
  const row = await resolveAssessment(db, tenantId, id);
  if (!row) throw conflict('no_assessment', 'Start an assessment first');
  return row;
}

export function assertWritable(row: { status: string }) {
  if (row.status === 'ARCHIVED' || row.status === 'COMPLETED') {
    throw conflict('assessment_archived', 'This assessment is archived and cannot be changed');
  }
}

export async function listAssessments(db: TenantDb, scope: Scope, page: PageArgs) {
  const rows = await db.assessment.findMany({
    where: { tenantId: scope.tenantId, ...(page.cursor ? { id: { lt: page.cursor } } : {}) },
    select: ASSESSMENT_SELECT,
    orderBy: { id: 'desc' },
    take: page.limit + 1,
  });
  const { data, next_cursor } = pageOf(rows, page.limit, (r) => r.id);
  return {
    data: await Promise.all(data.map((r) => assessmentView(db, scope.tenantId, r))),
    next_cursor,
  };
}

export async function getAssessmentDetail(
  db: TenantDb,
  scope: Scope,
  id: string,
): Promise<Schemas['AssessmentDetail']> {
  const row = await resolveAssessment(db, scope.tenantId, id);
  if (!row) throw notFound();
  const [view, questions, answers] = await Promise.all([
    assessmentView(db, scope.tenantId, row),
    db.applicabilityQuestion.findMany({
      where: { catalogueVersionId: row.catalogueVersionId },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    }),
    db.applicabilityAnswer.findMany({ where: { tenantId: scope.tenantId, assessmentId: row.id } }),
  ]);
  const byQuestion = new Map(answers.map((a) => [a.questionId, a]));
  return {
    ...view,
    questions: questions.map((q) => {
      const a = byQuestion.get(q.id);
      return {
        key: q.key,
        text: q.text,
        help_text: q.helpText,
        answer_type: q.answerType,
        options: Array.isArray(q.options)
          ? (q.options as Array<{ value: string; label: string }>)
          : null,
        answer: a
          ? {
              value: a.answer as JsonValue,
              rationale: a.rationale,
              answered_at: a.answeredAt.toISOString(),
            }
          : null,
      };
    }),
  };
}

export async function startAssessment(
  db: TenantDb,
  scope: Scope,
  input: { catalogueVersionId?: string; title?: string },
): Promise<Schemas['AssessmentDetail']> {
  const { tenantId } = scope;
  await lockKey(db, `assessment:start:${tenantId}`);
  const open = await db.assessment.findFirst({
    where: { tenantId, status: { in: [...OPEN_STATUSES] } },
    select: { id: true },
  });
  if (open) {
    throw conflict(
      'assessment_in_progress',
      'An assessment is already open. Archive it before starting another.',
    );
  }
  const catalogue = input.catalogueVersionId
    ? await db.catalogueVersion.findUnique({
        where: { id: input.catalogueVersionId },
        select: { id: true, status: true },
      })
    : await db.catalogueVersion.findFirst({
        where: { status: 'APPROVED' },
        orderBy: [{ approvedAt: 'desc' }, { id: 'desc' }],
        select: { id: true, status: true },
      });
  if (!catalogue) {
    if (input.catalogueVersionId) throw notFound();
    throw conflict('no_approved_catalogue', 'No approved catalogue is loaded yet');
  }
  if (catalogue.status !== 'APPROVED') {
    throw unprocessable(
      'catalogue_not_approved',
      'An assessment can only use an approved catalogue version',
    );
  }
  const definitions = await db.controlDefinition.findMany({
    where: { catalogueVersionId: catalogue.id },
    select: { id: true, applicabilityRule: true },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
  });
  if (definitions.length === 0) {
    throw conflict('empty_catalogue', 'The catalogue version has no controls');
  }
  const last = await db.assessment.findFirst({
    where: { tenantId, type: 'DPDP_READINESS' },
    orderBy: { version: 'desc' },
    select: { version: true },
  });
  const version = (last?.version ?? 0) + 1;
  const assessment = await db.assessment.create({
    data: {
      tenantId,
      catalogueVersionId: catalogue.id,
      type: 'DPDP_READINESS',
      status: 'DRAFT',
      title: input.title ?? `Assessment ${version}`,
      version,
      startedById: scope.userId,
    },
    select: { id: true },
  });
  const none = new Map<string, JsonValue>();
  await db.control.createMany({
    data: definitions.map((d) => ({
      tenantId,
      assessmentId: assessment.id,
      controlDefinitionId: d.id,
      applicability: deriveApplicability(d.applicabilityRule as ApplicabilityRule | null, none),
      status: 'UNKNOWN' as const,
    })),
  });
  const created = await db.control.findMany({
    where: { tenantId, assessmentId: assessment.id },
    select: { id: true, applicability: true },
  });
  await db.controlStatusEvent.createMany({
    data: created.map((c) => ({
      tenantId,
      controlId: c.id,
      fromStatus: null,
      toStatus: 'UNKNOWN' as const,
      fromApplicability: null,
      toApplicability: c.applicability,
      actorType: scope.actor.type,
      actorId: scope.actor.id,
      note: 'assessment_started',
    })),
  });
  await scope.effects.audit(db, {
    action: 'assessment.started',
    targetType: 'assessment',
    targetId: assessment.id,
    metadata: { version, catalogueVersionId: catalogue.id, controlCount: created.length },
  });
  await scope.effects.emit(db, {
    type: 'assessment.started',
    aggregateType: 'assessment',
    aggregateId: assessment.id,
    data: {
      assessment_id: assessment.id,
      catalogue_version_id: catalogue.id,
      version,
      control_count: created.length,
    },
  });
  return getAssessmentDetail(db, scope, assessment.id);
}

export interface AnswerInput {
  questionKey: string;
  answer: unknown;
  rationale?: string | undefined;
}

export async function saveAnswers(
  db: TenantDb,
  scope: Scope,
  assessmentId: string,
  answers: readonly AnswerInput[],
): Promise<Schemas['SaveAnswersResponse']> {
  const { tenantId } = scope;
  await lockKey(db, `assessment:${assessmentId}`);
  const assessment = await resolveAssessment(db, tenantId, assessmentId);
  if (!assessment) throw notFound();
  assertWritable(assessment);

  const seen = new Set<string>();
  for (const a of answers) {
    if (seen.has(a.questionKey))
      throw invalid('duplicate_answer', `Question "${a.questionKey}" is answered twice`);
    seen.add(a.questionKey);
  }
  const questions = await db.applicabilityQuestion.findMany({
    where: { catalogueVersionId: assessment.catalogueVersionId, key: { in: [...seen] } },
  });
  const byKey = new Map(questions.map((q) => [q.key, q]));
  for (const a of answers) {
    const q = byKey.get(a.questionKey);
    if (!q)
      throw invalid(
        'unknown_question',
        `Question "${a.questionKey}" is not in this catalogue version`,
      );
    const problem = checkAnswerShape(q, a.answer);
    if (problem) throw unprocessable('invalid_answer', `Answer to "${a.questionKey}": ${problem}`);
  }

  const existing = await db.applicabilityAnswer.findMany({
    where: { tenantId, assessmentId, questionId: { in: questions.map((q) => q.id) } },
  });
  const existingByQuestion = new Map(existing.map((e) => [e.questionId, e]));
  let changed = 0;
  for (const a of answers) {
    const q = byKey.get(a.questionKey)!;
    const current = existingByQuestion.get(q.id);
    const same =
      current &&
      JSON.stringify(current.answer) === JSON.stringify(a.answer) &&
      (current.rationale ?? null) === (a.rationale ?? null);
    if (same) continue;
    changed += 1;
    const data = {
      answer: a.answer as Json,
      rationale: a.rationale ?? null,
      answeredById: scope.userId,
      answeredAt: scope.now,
      approvedById: null,
      approvedAt: null,
    };
    if (current) await db.applicabilityAnswer.update({ where: { id: current.id }, data });
    else {
      await db.applicabilityAnswer.create({
        data: { tenantId, assessmentId, questionId: q.id, ...data },
      });
    }
  }
  if (assessment.status === 'DRAFT' && answers.length > 0) {
    await db.assessment.update({ where: { id: assessmentId }, data: { status: 'IN_PROGRESS' } });
  }
  const controls = await rederiveControls(db, scope, assessmentId);
  await scope.effects.audit(db, {
    action: 'assessment.answers_saved',
    targetType: 'assessment',
    targetId: assessmentId,
    metadata: { answers: answers.length, changed },
  });
  const fresh = await resolveAssessment(db, tenantId, assessmentId);
  return { assessment: await assessmentView(db, tenantId, fresh!), changed, controls };
}

/**
 * Recomputes every control's applicability from the saved answers and records each change as a status
 * event (actor = the person whose answer caused it). An approved not-applicable stays only while the
 * answers still say "not applicable"; otherwise the approval is withdrawn (and the rationale cleared).
 */
export async function rederiveControls(db: TenantDb, scope: Scope, assessmentId: string) {
  const { tenantId } = scope;
  const answers = await db.applicabilityAnswer.findMany({
    where: { tenantId, assessmentId },
    select: { answer: true, question: { select: { key: true } } },
  });
  const map = new Map<string, JsonValue>(
    answers.map((a) => [a.question.key, a.answer as JsonValue]),
  );
  const controls = await db.control.findMany({
    where: { tenantId, assessmentId },
    select: {
      id: true,
      status: true,
      applicability: true,
      controlDefinition: { select: { applicabilityRule: true } },
    },
  });
  type Applicability = (typeof controls)[number]['applicability'];
  type Move = { from: Applicability; to: Applicability };
  const groups = new Map<
    string,
    { move: Move; ids: string[]; status: (typeof controls)[number]['status'][] }
  >();
  const counts = {
    applicable: 0,
    undetermined: 0,
    not_applicable_proposed: 0,
    not_applicable_approved: 0,
  };
  for (const c of controls) {
    const derived = deriveApplicability(
      c.controlDefinition.applicabilityRule as ApplicabilityRule | null,
      map,
    );
    const next =
      c.applicability === 'NOT_APPLICABLE_APPROVED' && derived === 'NOT_APPLICABLE_PROPOSED'
        ? 'NOT_APPLICABLE_APPROVED'
        : derived;
    if (next === 'APPLICABLE') counts.applicable += 1;
    else if (next === 'UNDETERMINED') counts.undetermined += 1;
    else if (next === 'NOT_APPLICABLE_PROPOSED') counts.not_applicable_proposed += 1;
    else counts.not_applicable_approved += 1;
    if (next === c.applicability) continue;
    const key = `${c.applicability}>${next}`;
    const g = groups.get(key) ?? { move: { from: c.applicability, to: next }, ids: [], status: [] };
    g.ids.push(c.id);
    g.status.push(c.status);
    groups.set(key, g);
  }
  for (const g of groups.values()) {
    const withdrawn = g.move.from === 'NOT_APPLICABLE_APPROVED';
    await db.control.updateMany({
      where: { tenantId, assessmentId, id: { in: g.ids } },
      data: {
        applicability: g.move.to,
        ...(withdrawn ? { naRationale: null, naApprovedById: null, naApprovedAt: null } : {}),
      },
    });
    await db.controlStatusEvent.createMany({
      data: g.ids.map((id, i) => ({
        tenantId,
        controlId: id,
        fromStatus: g.status[i]!,
        toStatus: g.status[i]!,
        fromApplicability: g.move.from,
        toApplicability: g.move.to,
        actorType: scope.actor.type,
        actorId: scope.actor.id,
        note: withdrawn ? 'approval_withdrawn_answers_changed' : 'derived_from_answers',
      })),
    });
  }
  return counts;
}

export async function archiveAssessment(
  db: TenantDb,
  scope: Scope,
  id: string,
): Promise<Schemas['Assessment']> {
  await lockKey(db, `assessment:${id}`);
  const row = await resolveAssessment(db, scope.tenantId, id);
  if (!row) throw notFound();
  if (row.status === 'ARCHIVED')
    throw conflict('already_archived', 'The assessment is already archived');
  await db.assessment.update({
    where: { id },
    data: { status: 'ARCHIVED', completedAt: scope.now },
  });
  await scope.effects.audit(db, {
    action: 'assessment.archived',
    targetType: 'assessment',
    targetId: id,
    metadata: { version: row.version },
  });
  return assessmentView(db, scope.tenantId, (await resolveAssessment(db, scope.tenantId, id))!);
}

export { catalogueSummary };
