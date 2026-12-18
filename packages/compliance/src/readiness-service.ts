/**
 * Readiness (M40): live calculation and stored snapshots. The arithmetic is in readiness.ts (pure);
 * this file loads the controls, applies the effective status (an expired control is not verified) and
 * stores a ReadinessResult pinned to the catalogue version.
 */
import type { Prisma, TenantDb } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import { requireAssessment } from './assessments.js';
import { SYSTEM_USER_ID, pageOf, type PageArgs, type Scope } from './common.js';
import { lapsedVerified, sweepExpired } from './controls.js';
import { notFound } from './errors.js';
import {
  READINESS_LABEL,
  computeReadiness,
  type Blocker,
  type ClauseCounts,
  type Limitation,
  type ReadinessComputation,
  type ReadinessControl,
} from './readiness.js';

async function loadControls(db: TenantDb, scope: Scope, assessmentId: string) {
  const rows = await db.control.findMany({
    where: { tenantId: scope.tenantId, assessmentId },
    select: {
      id: true,
      applicability: true,
      status: true,
      expiresAt: true,
      controlDefinition: {
        select: {
          code: true,
          category: true,
          isMandatory: true,
          rule6Clause: true,
          requirementLinks: { select: { requirement: { select: { effectiveAt: true } } } },
        },
      },
    },
    orderBy: { id: 'asc' },
  });
  const lapsed = await lapsedVerified(db, scope, rows);
  return rows.map((r): ReadinessControl => {
    const future = r.controlDefinition.requirementLinks
      .map((l) => l.requirement.effectiveAt)
      .filter((d): d is Date => d !== null && d > scope.now)
      .sort((a, b) => a.getTime() - b.getTime())[0];
    return {
      id: r.id,
      code: r.controlDefinition.code,
      isMandatory: r.controlDefinition.isMandatory,
      category: r.controlDefinition.category,
      rule6Clause: r.controlDefinition.rule6Clause,
      applicability: r.applicability,
      // A lapsed control is passed as expired so the pure engine counts it as not verified.
      status: r.status === 'VERIFIED' && lapsed.has(r.id) ? 'EXPIRED' : r.status,
      expiresAt: r.expiresAt,
      futureEffectiveAt: future ?? null,
    };
  });
}

function view(
  base: {
    assessmentId: string;
    catalogue: Schemas['AssessmentCatalogueRef'];
    computedAt: Date;
    snapshotId: string | null;
  },
  c: {
    applicableCount: number;
    verifiedCount: number;
    undeterminedCount: number;
    openMandatoryCount: number;
    excludedNaCount: number;
    scorePercent: number;
    ready: boolean;
    blockers: Blocker[];
    limitations: Limitation[];
    byStatus: Record<string, number>;
    byRule6Clause: Record<string, ClauseCounts>;
    byCategory: Record<string, ClauseCounts>;
  },
): Schemas['Readiness'] {
  return {
    label: READINESS_LABEL as Schemas['Readiness']['label'],
    assessment_id: base.assessmentId,
    catalogue: base.catalogue,
    computed_at: base.computedAt.toISOString(),
    snapshot_id: base.snapshotId,
    applicable_count: c.applicableCount,
    verified_count: c.verifiedCount,
    undetermined_count: c.undeterminedCount,
    open_mandatory_count: c.openMandatoryCount,
    excluded_na_count: c.excludedNaCount,
    score_percent: c.scorePercent,
    ready_for_final_assessment: c.ready,
    blockers: c.blockers as Schemas['ReadinessBlocker'][],
    limitations: c.limitations,
    breakdown: {
      by_status: c.byStatus,
      by_rule6_clause: c.byRule6Clause,
      by_category: c.byCategory,
    },
  };
}

async function compute(db: TenantDb, scope: Scope, assessmentId: string | null) {
  const assessment = await requireAssessment(db, scope.tenantId, assessmentId);
  const controls = await loadControls(db, scope, assessment.id);
  const [questions, answered] = await Promise.all([
    db.applicabilityQuestion.count({
      where: { catalogueVersionId: assessment.catalogueVersionId },
    }),
    db.applicabilityAnswer.count({
      where: { tenantId: scope.tenantId, assessmentId: assessment.id },
    }),
  ]);
  const computation = computeReadiness({
    controls,
    unansweredQuestions: Math.max(0, questions - answered),
    now: scope.now,
  });
  const catalogue: Schemas['AssessmentCatalogueRef'] = {
    id: assessment.catalogueVersion.id,
    framework_code: assessment.catalogueVersion.framework.code,
    version: assessment.catalogueVersion.version,
    effective_at: assessment.catalogueVersion.effectiveAt?.toISOString() ?? null,
    legal_source_note: assessment.catalogueVersion.legalSourceNote,
  };
  return { assessment, computation, catalogue };
}

export async function getReadiness(
  db: TenantDb,
  scope: Scope,
  assessmentId: string | null,
): Promise<Schemas['Readiness']> {
  const { assessment, computation, catalogue } = await compute(db, scope, assessmentId);
  return view(
    { assessmentId: assessment.id, catalogue, computedAt: scope.now, snapshotId: null },
    computation,
  );
}

export interface SnapshotOptions {
  /** The outbox event that caused this snapshot (system snapshots), so a retried event stores one only. */
  triggerEventId?: string;
}

export async function createSnapshot(
  db: TenantDb,
  scope: Scope,
  assessmentId: string | null,
  options: SnapshotOptions = {},
): Promise<Schemas['Readiness']> {
  const first = await requireAssessment(db, scope.tenantId, assessmentId);
  await sweepExpired(db, scope, first.id);
  const { assessment, computation: c, catalogue } = await compute(db, scope, first.id);
  const details = {
    blockers: c.blockers,
    limitations: c.limitations,
    breakdown: {
      by_status: c.byStatus,
      by_rule6_clause: c.byRule6Clause,
      by_category: c.byCategory,
    },
    na_pending_count: c.naPendingCount,
    label: READINESS_LABEL,
    ...(options.triggerEventId ? { trigger_event_id: options.triggerEventId } : {}),
  } as unknown as Prisma.InputJsonObject;
  const row = await db.readinessResult.create({
    data: {
      tenantId: scope.tenantId,
      assessmentId: assessment.id,
      catalogueVersionId: assessment.catalogueVersionId,
      applicableCount: c.applicableCount,
      verifiedCount: c.verifiedCount,
      undeterminedCount: c.undeterminedCount,
      openMandatoryCount: c.openMandatoryCount,
      excludedNaCount: c.excludedNaCount,
      scorePercent: c.scorePercent,
      readyForFinalAssessment: c.ready,
      limitations: c.limitations.map((l) => l.message).join('\n'),
      details,
      computedById: scope.userId === SYSTEM_USER_ID ? null : scope.userId,
      computedAt: scope.now,
    },
    select: { id: true },
  });
  await scope.effects.audit(db, {
    action: 'readiness.snapshot_created',
    targetType: 'readiness_result',
    targetId: row.id,
    metadata: {
      assessmentId: assessment.id,
      applicableCount: c.applicableCount,
      verifiedCount: c.verifiedCount,
      openMandatoryCount: c.openMandatoryCount,
      ready: c.ready,
    },
  });
  await scope.effects.emit(db, {
    type: 'readiness.snapshot_created',
    aggregateType: 'readiness_result',
    aggregateId: row.id,
    data: {
      snapshot_id: row.id,
      assessment_id: assessment.id,
      catalogue_version_id: assessment.catalogueVersionId,
      score_percent: c.scorePercent,
      open_mandatory_count: c.openMandatoryCount,
      ready_for_final_assessment: c.ready,
    },
  });
  return view(
    { assessmentId: assessment.id, catalogue, computedAt: scope.now, snapshotId: row.id },
    c,
  );
}

export async function listSnapshots(
  db: TenantDb,
  scope: Scope,
  assessmentId: string | null,
  page: PageArgs,
): Promise<{ data: Schemas['Readiness'][]; next_cursor: string | null }> {
  const assessment = await requireAssessment(db, scope.tenantId, assessmentId).catch(
    (e: unknown) => {
      throw e;
    },
  );
  const rows = await db.readinessResult.findMany({
    where: {
      tenantId: scope.tenantId,
      assessmentId: assessment.id,
      ...(page.cursor ? { id: { lt: page.cursor } } : {}),
    },
    include: {
      catalogueVersion: {
        select: {
          id: true,
          version: true,
          effectiveAt: true,
          legalSourceNote: true,
          framework: { select: { code: true } },
        },
      },
    },
    orderBy: { id: 'desc' },
    take: page.limit + 1,
  });
  const { data, next_cursor } = pageOf(rows, page.limit, (r) => r.id);
  return {
    data: data.map((r) => {
      const details = r.details as unknown as {
        blockers: Blocker[];
        limitations: Limitation[];
        breakdown: {
          by_status: Record<string, number>;
          by_rule6_clause: Record<string, ClauseCounts>;
          by_category: Record<string, ClauseCounts>;
        };
      };
      return view(
        {
          assessmentId: r.assessmentId,
          catalogue: {
            id: r.catalogueVersion.id,
            framework_code: r.catalogueVersion.framework.code,
            version: r.catalogueVersion.version,
            effective_at: r.catalogueVersion.effectiveAt?.toISOString() ?? null,
            legal_source_note: r.catalogueVersion.legalSourceNote,
          },
          computedAt: r.computedAt,
          snapshotId: r.id,
        },
        {
          applicableCount: r.applicableCount,
          verifiedCount: r.verifiedCount,
          undeterminedCount: r.undeterminedCount,
          openMandatoryCount: r.openMandatoryCount,
          excludedNaCount: r.excludedNaCount,
          scorePercent: Number(r.scorePercent),
          ready: r.readyForFinalAssessment,
          blockers: details.blockers,
          limitations: details.limitations,
          byStatus: details.breakdown.by_status,
          byRule6Clause: details.breakdown.by_rule6_clause,
          byCategory: details.breakdown.by_category,
        },
      );
    }),
    next_cursor,
  };
}

export type { ReadinessComputation };
export { notFound };
