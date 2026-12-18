/**
 * Read-only figures for the workspace home (M06). Real counts from the same tables the compliance screens
 * use; nothing is estimated, cached or filled in. A workspace with no assessment has no figures at all
 * (the callers say so instead of showing zeros that look like results).
 */
import type { TenantDb } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import type { Scope } from './common.js';
import { DAY_MS } from './common.js';
import { lapsedVerified } from './controls.js';
import { resolveAssessment } from './assessments.js';
import { getReadiness } from './readiness-service.js';
import { CONTROL_STATUSES, type ControlStatusValue } from './state-machine.js';

export type DashboardReadiness = Schemas['DashboardReadiness'];
export type DashboardTasks = Schemas['DashboardTasks'];
export type DashboardControls = Schemas['DashboardControls'];

const OPEN_TASK_STATUSES = ['OPEN', 'IN_PROGRESS', 'BLOCKED'] as const;
export const DASHBOARD_BLOCKER_LIMIT = 5;

/** Null when the workspace has no assessment yet. */
export async function dashboardReadiness(
  db: TenantDb,
  scope: Scope,
): Promise<DashboardReadiness | null> {
  const assessment = await resolveAssessment(db, scope.tenantId, null);
  if (!assessment) return null;
  const r = await getReadiness(db, scope, assessment.id);
  const mandatory = r.blockers.flatMap((b) =>
    b.kind === 'MANDATORY_CONTROL_OPEN'
      ? [{ control_id: b.control_id, control_code: b.control_code, reason: String(b.reason) }]
      : [],
  );
  return {
    label: r.label,
    assessment_id: r.assessment_id,
    catalogue: { framework_code: r.catalogue.framework_code, version: r.catalogue.version },
    computed_at: r.computed_at,
    score_percent: r.score_percent,
    applicable_count: r.applicable_count,
    verified_count: r.verified_count,
    open_mandatory_count: r.open_mandatory_count,
    ready_for_final_assessment: r.ready_for_final_assessment,
    blocker_count: r.blockers.length,
    blockers: mandatory.slice(0, DASHBOARD_BLOCKER_LIMIT),
  };
}

/** `restrictToUserId`: an owner-scoped role sees only tasks assigned to them. */
export async function dashboardTasks(
  db: TenantDb,
  scope: Scope,
  restrictToUserId: string | null,
): Promise<DashboardTasks> {
  const base = {
    tenantId: scope.tenantId,
    status: { in: [...OPEN_TASK_STATUSES] },
    ...(restrictToUserId ? { assigneeUserId: restrictToUserId } : {}),
  };
  const weekEnd = new Date(scope.now.getTime() + 7 * DAY_MS);
  const [open, overdue, dueThisWeek] = await Promise.all([
    db.task.count({ where: base }),
    db.task.count({ where: { ...base, dueAt: { lt: scope.now } } }),
    db.task.count({ where: { ...base, dueAt: { gte: scope.now, lt: weekEnd } } }),
  ]);
  return { open_count: open, overdue_count: overdue, due_this_week_count: dueThisWeek };
}

/** Null when the workspace has no assessment yet. A VERIFIED control past its evidence counts as EXPIRED. */
export async function dashboardControls(
  db: TenantDb,
  scope: Scope,
  restrictToUserId: string | null,
): Promise<DashboardControls | null> {
  const assessment = await resolveAssessment(db, scope.tenantId, null);
  if (!assessment) return null;
  const rows = await db.control.findMany({
    where: {
      tenantId: scope.tenantId,
      assessmentId: assessment.id,
      ...(restrictToUserId ? { ownerUserId: restrictToUserId } : {}),
    },
    select: { id: true, assessmentId: true, status: true, applicability: true, expiresAt: true },
  });
  const lapsed = await lapsedVerified(db, scope, rows);
  const byStatus = Object.fromEntries(CONTROL_STATUSES.map((s) => [s, 0])) as Record<
    ControlStatusValue,
    number
  >;
  let notApplicable = 0;
  for (const row of rows) {
    if (row.applicability === 'NOT_APPLICABLE_APPROVED') {
      notApplicable += 1;
      continue;
    }
    const status: ControlStatusValue =
      row.status === 'VERIFIED' && lapsed.has(row.id) ? 'EXPIRED' : row.status;
    byStatus[status] += 1;
  }
  return {
    assessment_id: assessment.id,
    total_count: rows.length,
    not_applicable_approved_count: notApplicable,
    by_status: byStatus as Record<string, number>,
  };
}
