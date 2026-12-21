/**
 * M26 breach service. Inside the caller's withTenant() transaction.
 *
 * Declaring an incident starts the clock (`aware_at`) and, in the same transaction, creates the
 * work that must not be forgotten: an immediate-notice task due at once, a detailed-report
 * reminder task due at `aware_at + 72 h`, and a separate CERT-In assessment task. Status changes
 * run through the case engine's breach state machine. A confirmed breach cannot be closed until
 * its notifications have delivery proof, the Board detailed report has been sent, and the CERT-In
 * assessment is recorded: these are product gates for the legal owner to validate.
 */
import { writeAuditEvent, type Prisma, type TenantContext, type TenantDb } from '@dpdp/database';
import { applyCaseAction } from '../cases/state-machine.js';
import { GovernanceError, prismaCode } from '../errors.js';
import type { Actor } from '../inventory/service.js';
import type {
  ExtensionInput,
  IncidentActionInput,
  IncidentCreate,
  IncidentStatus,
  IncidentUpdate,
  NotificationCreate,
  NotificationTransition,
} from './schemas.js';

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const HOUR_MS = 3_600_000;
export const REPORT_WINDOW_HOURS = 72;
const SOURCE = 'incident';
const OPEN: ('OPEN' | 'IN_PROGRESS' | 'BLOCKED')[] = ['OPEN', 'IN_PROGRESS', 'BLOCKED'];

/** Titles identify the three tasks created with an incident. */
export const INCIDENT_TASKS = {
  immediate: 'Send the immediate breach notice and record delivery proof',
  report: 'Send the detailed breach report and record delivery proof',
  certIn: 'Assess CERT-In applicability for this incident',
} as const;

const SELECT = {
  id: true,
  reference: true,
  title: true,
  description: true,
  status: true,
  severity: true,
  occurredAt: true,
  detectedAt: true,
  awareAt: true,
  containedAt: true,
  closedAt: true,
  isPersonalDataBreach: true,
  affectedPrincipalsEstimate: true,
  affectedPrincipalCategories: true,
  detailedReportDueAt: true,
  boardExtensionUntil: true,
  boardExtensionReference: true,
  certInApplicable: true,
  certInAssessmentNotes: true,
  rootCause: true,
  remediation: true,
  leadUserId: true,
  createdAt: true,
  updatedAt: true,
  dataElements: { select: { dataElementId: true }, orderBy: { id: 'asc' } },
} satisfies Prisma.IncidentSelect;

type Row = Prisma.IncidentGetPayload<{ select: typeof SELECT }>;

export interface IncidentView {
  id: string;
  reference: string;
  title: string;
  description: string | null;
  status: string;
  severity: string;
  occurred_at: string | null;
  detected_at: string;
  aware_at: string;
  contained_at: string | null;
  closed_at: string | null;
  is_personal_data_breach: boolean | null;
  affected_principals_estimate: number | null;
  affected_principal_categories: string[];
  /** aware_at + 72 h. Never changes. */
  detailed_report_due_at: string;
  board_extension_until: string | null;
  board_extension_reference: string | null;
  /** The deadline that applies now: the Board extension if one was recorded. */
  effective_report_due_at: string;
  cert_in_applicable: boolean | null;
  cert_in_assessment_notes: string | null;
  root_cause: string | null;
  remediation: string | null;
  lead_user_id: string | null;
  data_element_ids: string[];
  tasks: { id: string; title: string; status: string; due_at: string | null }[];
  created_at: string;
  updated_at: string;
}

async function tasksOf(db: TenantDb, id: string) {
  const tasks = await db.task.findMany({
    where: { sourceType: SOURCE, sourceId: id },
    select: { id: true, title: true, status: true, dueAt: true },
    orderBy: { id: 'asc' },
  });
  return tasks.map((t) => ({ id: t.id, title: t.title, status: t.status, due_at: iso(t.dueAt) }));
}

function view(r: Row, tasks: IncidentView['tasks']): IncidentView {
  return {
    id: r.id,
    reference: r.reference,
    title: r.title,
    description: r.description,
    status: r.status,
    severity: r.severity,
    occurred_at: iso(r.occurredAt),
    detected_at: r.detectedAt.toISOString(),
    aware_at: r.awareAt.toISOString(),
    contained_at: iso(r.containedAt),
    closed_at: iso(r.closedAt),
    is_personal_data_breach: r.isPersonalDataBreach,
    affected_principals_estimate: r.affectedPrincipalsEstimate,
    affected_principal_categories: r.affectedPrincipalCategories,
    detailed_report_due_at: r.detailedReportDueAt.toISOString(),
    board_extension_until: iso(r.boardExtensionUntil),
    board_extension_reference: r.boardExtensionReference,
    effective_report_due_at: (r.boardExtensionUntil ?? r.detailedReportDueAt).toISOString(),
    cert_in_applicable: r.certInApplicable,
    cert_in_assessment_notes: r.certInAssessmentNotes,
    root_cause: r.rootCause,
    remediation: r.remediation,
    lead_user_id: r.leadUserId,
    data_element_ids: r.dataElements.map((d) => d.dataElementId),
    tasks,
    created_at: r.createdAt.toISOString(),
    updated_at: r.updatedAt.toISOString(),
  };
}

async function load(db: TenantDb, id: string): Promise<Row> {
  const row = await db.incident.findFirst({ where: { id }, select: SELECT });
  if (!row) throw new GovernanceError('not_found', 'Not found');
  return row;
}

export async function getIncident(db: TenantDb, id: string): Promise<IncidentView> {
  return view(await load(db, id), await tasksOf(db, id));
}

export async function getIncidentAccessFacts(db: TenantDb, id: string) {
  const row = await db.incident.findFirst({ where: { id }, select: { leadUserId: true } });
  if (!row) throw new GovernanceError('not_found', 'Not found');
  return { ownerUserId: row.leadUserId, departmentId: null };
}

export async function listIncidents(
  db: TenantDb,
  opts: { cursor: string | null; limit: number; status?: IncidentStatus },
): Promise<{ data: IncidentView[]; next_cursor: string | null }> {
  const rows = await db.incident.findMany({
    where: {
      ...(opts.status ? { status: opts.status } : {}),
      ...(opts.cursor ? { id: { gt: opts.cursor } } : {}),
    },
    select: SELECT,
    orderBy: { id: 'asc' },
    take: opts.limit + 1,
  });
  const page = rows.slice(0, opts.limit);
  const tasks = await db.task.findMany({
    where: { sourceType: SOURCE, sourceId: { in: page.map((r) => r.id) } },
    select: { id: true, title: true, status: true, dueAt: true, sourceId: true },
    orderBy: { id: 'asc' },
  });
  return {
    data: page.map((r) =>
      view(
        r,
        tasks
          .filter((t) => t.sourceId === r.id)
          .map((t) => ({ id: t.id, title: t.title, status: t.status, due_at: iso(t.dueAt) })),
      ),
    ),
    next_cursor: rows.length > opts.limit && page.length ? page[page.length - 1]!.id : null,
  };
}

async function newReference(db: TenantDb, now: Date): Promise<string> {
  const day = now.toISOString().slice(0, 10).replace(/-/g, '');
  for (let i = 0; i < 8; i += 1) {
    const suffix = Math.floor(Math.random() * 0x10000)
      .toString(16)
      .toUpperCase()
      .padStart(4, '0');
    const ref = `INC-${day}-${suffix}`;
    // Checked first: a unique-violation inside a transaction would abort the whole transaction.
    if (!(await db.incident.findFirst({ where: { reference: ref }, select: { id: true } })))
      return ref;
  }
  throw new GovernanceError('conflict', 'Could not allocate an incident reference. Try again.');
}

async function assertMember(db: TenantDb, userId: string | null | undefined) {
  if (
    userId &&
    !(await db.membership.findFirst({ where: { userId, status: 'ACTIVE' }, select: { id: true } }))
  ) {
    throw new GovernanceError('invalid_reference', 'Unknown lead', { field: 'lead_user_id' });
  }
}

async function assertElements(db: TenantDb, ids: string[]) {
  const unique = [...new Set(ids)];
  if (
    unique.length &&
    (await db.dataElement.count({ where: { id: { in: unique } } })) !== unique.length
  ) {
    throw new GovernanceError('invalid_reference', 'Unknown data element', {
      field: 'data_element_ids',
    });
  }
}

/**
 * Opens an incident and starts the clock. In one transaction: the record, the three tasks, the
 * `incident.created` outbox event and the audit event.
 */
export async function createIncident(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  input: IncidentCreate,
  now: Date = new Date(),
): Promise<IncidentView> {
  const aware = new Date(input.aware_at);
  if (aware.getTime() > now.getTime() + 5 * 60_000) {
    throw new GovernanceError('validation_failed', 'aware_at is in the future', {
      errors: [{ field: 'aware_at', code: 'in_future' }],
    });
  }
  await assertMember(db, input.lead_user_id);
  await assertElements(db, input.data_element_ids);
  const due = new Date(aware.getTime() + REPORT_WINDOW_HOURS * HOUR_MS);
  const reference = await newReference(db, now);
  const created = await db.incident.create({
    data: {
      tenantId: ctx.tenantId,
      reference,
      title: input.title,
      description: input.description ?? null,
      severity: input.severity,
      occurredAt: input.occurred_at ? new Date(input.occurred_at) : null,
      detectedAt: new Date(input.detected_at),
      awareAt: aware,
      detailedReportDueAt: due,
      leadUserId: input.lead_user_id ?? null,
      affectedPrincipalsEstimate: input.affected_principals_estimate ?? null,
      affectedPrincipalCategories: input.affected_principal_categories,
      createdById: actor.userId,
    },
    select: { id: true },
  });
  const elementIds = [...new Set(input.data_element_ids)];
  if (elementIds.length) {
    await db.incidentDataElement.createMany({
      data: elementIds.map((dataElementId) => ({
        tenantId: ctx.tenantId,
        incidentId: created.id,
        dataElementId,
      })),
    });
  }
  const task = (title: string, dueAt: Date | null, priority: 'CRITICAL' | 'HIGH') => ({
    tenantId: ctx.tenantId,
    title,
    status: 'OPEN' as const,
    priority,
    dueAt,
    sourceType: SOURCE,
    sourceId: created.id,
    assigneeUserId: input.lead_user_id ?? null,
    createdById: actor.userId,
  });
  await db.task.createMany({
    data: [
      task(INCIDENT_TASKS.immediate, now, 'CRITICAL'),
      task(INCIDENT_TASKS.report, due, 'CRITICAL'),
      // No deadline is set: the CERT-In timeline is for the legal owner to define.
      task(INCIDENT_TASKS.certIn, null, 'HIGH'),
    ],
  });
  await db.outboxEvent.create({
    data: {
      tenantId: ctx.tenantId,
      eventType: 'incident.created',
      aggregateType: 'incident',
      aggregateId: created.id,
      payload: {
        version: 1,
        actor: { type: ctx.actorType, id: ctx.actorId },
        subject_ref: null,
        data: { incident_id: created.id, severity: input.severity },
      },
      occurredAt: now,
    },
  });
  await writeAuditEvent(db, ctx, {
    action: 'incident.created',
    targetType: 'incident',
    targetId: created.id,
    metadata: { severity: input.severity },
  });
  return getIncident(db, created.id);
}

export async function updateIncident(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  id: string,
  patch: IncidentUpdate,
  now: Date = new Date(),
): Promise<IncidentView> {
  const row = await load(db, id);
  if (row.status === 'CLOSED') {
    throw new GovernanceError('invalid_state', 'A closed incident cannot be edited');
  }
  await assertMember(db, patch.lead_user_id);
  if (patch.data_element_ids) await assertElements(db, patch.data_element_ids);
  const data: Prisma.IncidentUncheckedUpdateInput = {};
  if (patch.title !== undefined) data.title = patch.title;
  if (patch.description !== undefined) data.description = patch.description;
  if (patch.severity !== undefined) data.severity = patch.severity;
  if (patch.occurred_at !== undefined) {
    data.occurredAt = patch.occurred_at ? new Date(patch.occurred_at) : null;
  }
  if (patch.lead_user_id !== undefined) data.leadUserId = patch.lead_user_id;
  if (patch.affected_principals_estimate !== undefined) {
    data.affectedPrincipalsEstimate = patch.affected_principals_estimate;
  }
  if (patch.affected_principal_categories !== undefined) {
    data.affectedPrincipalCategories = patch.affected_principal_categories;
  }
  if (patch.cert_in_applicable !== undefined) data.certInApplicable = patch.cert_in_applicable;
  if (patch.cert_in_assessment_notes !== undefined) {
    data.certInAssessmentNotes = patch.cert_in_assessment_notes;
  }
  if (patch.root_cause !== undefined) data.rootCause = patch.root_cause;
  if (patch.remediation !== undefined) data.remediation = patch.remediation;
  if (Object.keys(data).length) {
    await db.incident.update({ where: { tenantId_id: { tenantId: ctx.tenantId, id } }, data });
  }
  if (patch.data_element_ids) {
    await db.incidentDataElement.deleteMany({ where: { incidentId: id } });
    const ids = [...new Set(patch.data_element_ids)];
    if (ids.length) {
      await db.incidentDataElement.createMany({
        data: ids.map((dataElementId) => ({
          tenantId: ctx.tenantId,
          incidentId: id,
          dataElementId,
        })),
      });
    }
  }
  // Recording the CERT-In assessment completes its task.
  if (patch.cert_in_applicable !== undefined && patch.cert_in_applicable !== null) {
    await db.task.updateMany({
      where: {
        sourceType: SOURCE,
        sourceId: id,
        title: INCIDENT_TASKS.certIn,
        status: { in: OPEN },
      },
      data: { status: 'DONE', completedById: actor.userId, completedAt: now },
    });
  }
  await writeAuditEvent(db, ctx, {
    action: 'incident.updated',
    targetType: 'incident',
    targetId: id,
    metadata: { field_count: Object.keys(patch).length },
  });
  return getIncident(db, id);
}

async function closeGateViolations(
  db: TenantDb,
  row: Row,
): Promise<{ field: string; code: string }[]> {
  const v: { field: string; code: string }[] = [];
  if (row.certInApplicable === null) {
    v.push({ field: 'cert_in_applicable', code: 'cert_in_assessment_required' });
  }
  const notifications = await db.incidentNotification.findMany({
    where: { incidentId: row.id },
    select: { status: true, audience: true, kind: true },
  });
  if (notifications.some((n) => n.status !== 'SENT')) {
    v.push({ field: 'notifications', code: 'unsent_notifications' });
  }
  const boardReportSent = notifications.some(
    (n) =>
      n.status === 'SENT' && n.kind === 'DETAILED_REPORT' && n.audience === 'DATA_PROTECTION_BOARD',
  );
  if (!boardReportSent) v.push({ field: 'notifications', code: 'board_detailed_report_not_sent' });
  return v;
}

/** Guarded move through the breach state machine. See the route for which moves need `approve`. */
export async function transitionIncident(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  id: string,
  to: IncidentStatus,
  reason: string | undefined,
  now: Date = new Date(),
): Promise<IncidentView> {
  const row = await load(db, id);
  const result = applyCaseAction(
    {
      type: 'breach',
      status: row.status.toLowerCase() as never,
      reopenCount: 0,
      escalationLevel: 0,
      assigneeUserId: null,
      dueAt: null,
    },
    {
      kind: 'transition',
      to: to.toLowerCase() as never,
      actorUserId: actor.userId,
      ...(reason ? { reason } : {}),
    },
    now,
  );
  if (!result.ok) {
    if (
      ['invalid_transition', 'already_closed', 'unknown_status', 'not_closed'].includes(result.code)
    ) {
      throw new GovernanceError('invalid_state', result.message);
    }
    throw new GovernanceError('validation_failed', result.message, {
      errors: [{ field: 'reason', code: result.code }],
    });
  }
  if (to === 'CLOSED' && row.status === 'NOTIFYING') {
    const bad = await closeGateViolations(db, row);
    if (bad.length) {
      throw new GovernanceError('validation_failed', 'The incident cannot be closed yet', {
        errors: bad,
      });
    }
  }
  const data: Prisma.IncidentUncheckedUpdateInput = { status: to };
  if (to === 'CONFIRMED_BREACH') data.isPersonalDataBreach = true;
  if (to === 'NOT_A_BREACH') data.isPersonalDataBreach = false;
  if (to === 'CONTAINED') data.containedAt = now;
  if (to === 'CLOSED') data.closedAt = now;
  await db.incident.update({ where: { tenantId_id: { tenantId: ctx.tenantId, id } }, data });
  if (to === 'NOT_A_BREACH') {
    await db.incidentAction.create({
      data: {
        tenantId: ctx.tenantId,
        incidentId: id,
        actionType: 'DETERMINATION',
        description: reason!,
        actorId: actor.userId,
        occurredAt: now,
      },
    });
    // No breach: the notice and report tasks are no longer needed.
    await db.task.updateMany({
      where: { sourceType: SOURCE, sourceId: id, status: { in: OPEN } },
      data: { status: 'CANCELLED' },
    });
  }
  await writeAuditEvent(db, ctx, {
    action: 'incident.status_changed',
    targetType: 'incident',
    targetId: id,
    metadata: { from_status: row.status, to_status: to },
  });
  return getIncident(db, id);
}

/**
 * Records a Board extension of the detailed-report deadline. It needs a reason and the Board's
 * reference, is audited, and moves the reminder task. `aware_at` and the original 72 h deadline
 * stay as they were.
 */
export async function recordExtension(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  id: string,
  input: ExtensionInput,
  now: Date = new Date(),
): Promise<IncidentView> {
  const row = await load(db, id);
  if (row.status === 'CLOSED' || row.status === 'NOT_A_BREACH') {
    throw new GovernanceError('invalid_state', `A ${row.status} incident takes no extension`);
  }
  const until = new Date(input.board_extension_until);
  const current = row.boardExtensionUntil ?? row.detailedReportDueAt;
  if (until <= current) {
    throw new GovernanceError(
      'validation_failed',
      'The extension must end after the current deadline',
      {
        errors: [{ field: 'board_extension_until', code: 'not_after_current_deadline' }],
      },
    );
  }
  await db.incident.update({
    where: { tenantId_id: { tenantId: ctx.tenantId, id } },
    data: { boardExtensionUntil: until, boardExtensionReference: input.board_extension_reference },
  });
  await db.incidentAction.create({
    data: {
      tenantId: ctx.tenantId,
      incidentId: id,
      actionType: 'EXTENSION_GRANTED',
      description: input.reason,
      actorId: actor.userId,
      occurredAt: now,
    },
  });
  await db.task.updateMany({
    where: { sourceType: SOURCE, sourceId: id, title: INCIDENT_TASKS.report, status: { in: OPEN } },
    data: { dueAt: until },
  });
  await writeAuditEvent(db, ctx, {
    action: 'incident.extension_recorded',
    targetType: 'incident',
    targetId: id,
    metadata: { has_reference: true },
  });
  return getIncident(db, id);
}

// ---- Actions ----------------------------------------------------------------------------------

export interface IncidentActionView {
  id: string;
  incident_id: string;
  action_type: string;
  description: string;
  actor_id: string;
  occurred_at: string;
  evidence_id: string | null;
}

const ACTION_SELECT = {
  id: true,
  incidentId: true,
  actionType: true,
  description: true,
  actorId: true,
  occurredAt: true,
  evidenceId: true,
} as const;

const actionView = (a: {
  id: string;
  incidentId: string;
  actionType: string;
  description: string;
  actorId: string;
  occurredAt: Date;
  evidenceId: string | null;
}): IncidentActionView => ({
  id: a.id,
  incident_id: a.incidentId,
  action_type: a.actionType,
  description: a.description,
  actor_id: a.actorId,
  occurred_at: a.occurredAt.toISOString(),
  evidence_id: a.evidenceId,
});

export async function addIncidentAction(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  id: string,
  input: IncidentActionInput,
  now: Date = new Date(),
): Promise<IncidentActionView> {
  const row = await load(db, id);
  if (row.status === 'CLOSED') {
    throw new GovernanceError('invalid_state', 'A closed incident takes no new actions');
  }
  if (
    input.evidence_id &&
    !(await db.evidence.findFirst({ where: { id: input.evidence_id }, select: { id: true } }))
  ) {
    throw new GovernanceError('invalid_reference', 'Unknown evidence', { field: 'evidence_id' });
  }
  const a = await db.incidentAction.create({
    data: {
      tenantId: ctx.tenantId,
      incidentId: id,
      actionType: input.action_type,
      description: input.description,
      actorId: actor.userId,
      evidenceId: input.evidence_id ?? null,
      occurredAt: now,
    },
    select: ACTION_SELECT,
  });
  await writeAuditEvent(db, ctx, {
    action: 'incident.action_added',
    targetType: 'incident',
    targetId: id,
    metadata: { action_type: input.action_type },
  });
  return actionView(a);
}

export async function listIncidentActions(db: TenantDb, id: string): Promise<IncidentActionView[]> {
  await load(db, id);
  const rows = await db.incidentAction.findMany({
    where: { incidentId: id },
    select: ACTION_SELECT,
    orderBy: { occurredAt: 'asc' },
    take: 500,
  });
  return rows.map(actionView);
}

// ---- Notifications (drafts, approval, delivery proof) -----------------------------------------

export interface NotificationView {
  id: string;
  incident_id: string;
  audience: string;
  kind: string;
  status: string;
  channel: string | null;
  recipient_description: string | null;
  content_draft: string | null;
  due_at: string | null;
  approved_by_id: string | null;
  approved_at: string | null;
  sent_by_id: string | null;
  sent_at: string | null;
  delivery_reference: string | null;
  delivery_evidence_id: string | null;
}

const NOTIFICATION_SELECT = {
  id: true,
  incidentId: true,
  audience: true,
  kind: true,
  status: true,
  channel: true,
  recipientDescription: true,
  contentDraft: true,
  dueAt: true,
  approvedById: true,
  approvedAt: true,
  sentById: true,
  sentAt: true,
  deliveryReference: true,
  deliveryEvidenceId: true,
} satisfies Prisma.IncidentNotificationSelect;

const notificationView = (
  n: Prisma.IncidentNotificationGetPayload<{ select: typeof NOTIFICATION_SELECT }>,
): NotificationView => ({
  id: n.id,
  incident_id: n.incidentId,
  audience: n.audience,
  kind: n.kind,
  status: n.status,
  channel: n.channel,
  recipient_description: n.recipientDescription,
  content_draft: n.contentDraft,
  due_at: iso(n.dueAt),
  approved_by_id: n.approvedById,
  approved_at: iso(n.approvedAt),
  sent_by_id: n.sentById,
  sent_at: iso(n.sentAt),
  delivery_reference: n.deliveryReference,
  delivery_evidence_id: n.deliveryEvidenceId,
});

export async function createNotification(
  db: TenantDb,
  ctx: TenantContext,
  id: string,
  input: NotificationCreate,
): Promise<NotificationView> {
  const row = await load(db, id);
  if (row.status === 'CLOSED' || row.status === 'NOT_A_BREACH') {
    throw new GovernanceError(
      'invalid_state',
      `A ${row.status} incident takes no new notifications`,
    );
  }
  const n = await db.incidentNotification.create({
    data: {
      tenantId: ctx.tenantId,
      incidentId: id,
      audience: input.audience,
      kind: input.kind,
      channel: input.channel ?? null,
      recipientDescription: input.recipient_description ?? null,
      contentDraft: input.content_draft ?? null,
      dueAt: input.due_at ? new Date(input.due_at) : null,
    },
    select: NOTIFICATION_SELECT,
  });
  await writeAuditEvent(db, ctx, {
    action: 'incident.notification_drafted',
    targetType: 'incident',
    targetId: id,
    metadata: { audience: input.audience, kind: input.kind },
  });
  return notificationView(n);
}

export async function listNotifications(db: TenantDb, id: string): Promise<NotificationView[]> {
  await load(db, id);
  const rows = await db.incidentNotification.findMany({
    where: { incidentId: id },
    select: NOTIFICATION_SELECT,
    orderBy: { id: 'asc' },
    take: 200,
  });
  return rows.map(notificationView);
}

const NOTIFICATION_MOVES: Record<string, readonly string[]> = {
  DRAFT: ['APPROVED'],
  APPROVED: ['SENT', 'FAILED'],
  FAILED: ['APPROVED'],
  SENT: [],
};

/**
 * DRAFT -> APPROVED (needs a draft text; the route needs `approve`) -> SENT or FAILED.
 * SENT needs a send time and delivery proof: a reference or an evidence item. A draft is never
 * counted as a submission.
 */
export async function transitionNotification(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  incidentId: string,
  notificationId: string,
  input: NotificationTransition,
  now: Date = new Date(),
): Promise<NotificationView> {
  await load(db, incidentId);
  const n = await db.incidentNotification.findFirst({
    where: { id: notificationId, incidentId },
    select: NOTIFICATION_SELECT,
  });
  if (!n) throw new GovernanceError('not_found', 'Not found');
  if (!NOTIFICATION_MOVES[n.status]!.includes(input.to_status)) {
    throw new GovernanceError(
      'invalid_state',
      `A ${n.status} notification cannot move to ${input.to_status}`,
    );
  }
  const data: Prisma.IncidentNotificationUncheckedUpdateInput = { status: input.to_status };
  if (input.to_status === 'APPROVED') {
    if (!n.contentDraft) {
      throw new GovernanceError('validation_failed', 'There is no draft text to approve', {
        errors: [{ field: 'content_draft', code: 'required' }],
      });
    }
    Object.assign(data, { approvedById: actor.userId, approvedAt: now });
  }
  if (input.to_status === 'SENT') {
    const errors: { field: string; code: string }[] = [];
    if (!input.delivery_reference && !input.delivery_evidence_id) {
      errors.push({ field: 'delivery_reference', code: 'delivery_proof_required' });
    }
    const sentAt = input.sent_at ? new Date(input.sent_at) : now;
    if (sentAt.getTime() > now.getTime() + 5 * 60_000)
      errors.push({ field: 'sent_at', code: 'in_future' });
    if (errors.length) {
      throw new GovernanceError('validation_failed', 'Delivery proof is required', { errors });
    }
    if (input.delivery_evidence_id) {
      const ev = await db.evidence.findFirst({
        where: { id: input.delivery_evidence_id },
        select: { status: true },
      });
      if (!ev || ['REJECTED', 'EXPIRED', 'SUPERSEDED'].includes(ev.status)) {
        throw new GovernanceError('invalid_reference', 'Unknown or unusable evidence', {
          field: 'delivery_evidence_id',
        });
      }
    }
    Object.assign(data, {
      sentById: actor.userId,
      sentAt,
      deliveryReference: input.delivery_reference ?? null,
      deliveryEvidenceId: input.delivery_evidence_id ?? null,
    });
  }
  try {
    await db.incidentNotification.update({
      where: { tenantId_id: { tenantId: ctx.tenantId, id: notificationId } },
      data,
    });
  } catch (error) {
    if (prismaCode(error) === 'P2003') {
      throw new GovernanceError('invalid_reference', 'A referenced record does not exist');
    }
    throw error;
  }
  if (input.to_status === 'SENT' && n.audience === 'DATA_PROTECTION_BOARD') {
    const title =
      n.kind === 'DETAILED_REPORT'
        ? INCIDENT_TASKS.report
        : n.kind === 'INTIMATION'
          ? INCIDENT_TASKS.immediate
          : null;
    if (title) {
      await db.task.updateMany({
        where: { sourceType: SOURCE, sourceId: incidentId, title, status: { in: OPEN } },
        data: { status: 'DONE', completedById: actor.userId, completedAt: now },
      });
    }
  }
  await writeAuditEvent(db, ctx, {
    action: 'incident.notification_status_changed',
    targetType: 'incident',
    targetId: incidentId,
    metadata: {
      audience: n.audience,
      kind: n.kind,
      from_status: n.status,
      to_status: input.to_status,
    },
  });
  const updated = await db.incidentNotification.findFirstOrThrow({
    where: { id: notificationId },
    select: NOTIFICATION_SELECT,
  });
  return notificationView(updated);
}
