import { randomUUID } from 'node:crypto';
import { can } from '@dpdp/auth';
import { withTenant, type MembershipRole, type TenantContext } from '@dpdp/database';
import { seedMembership, seedUser, type OwnerClient } from '@dpdp/database/test-support';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  INCIDENT_TASKS,
  REPORT_WINDOW_HOURS,
  addIncidentAction,
  createIncident,
  createNotification,
  extensionSchema,
  getIncident,
  incidentUpdateSchema,
  listIncidentActions,
  listIncidents,
  listNotifications,
  recordExtension,
  transitionIncident,
  transitionNotification,
  updateIncident,
  type IncidentCreate,
  type IncidentStatus,
} from '../src/index.js';
import { createGovernanceRoutes } from '../src/routes.js';
import {
  createTestTenant,
  ownerClient,
  tenantContextFor,
  type TestTenant,
} from './support/fixtures.js';
import { createMemoryStorage } from './support/memory-storage.js';
import { billingWith } from './support/billing.js';

const HOUR = 3_600_000;
const NOW = new Date('2027-01-05T10:00:00.000Z');
const at = (hours: number) => new Date(NOW.getTime() + hours * HOUR);

let owner: OwnerClient;
let A: TestTenant;
let B: TestTenant;
let ctxA: TenantContext;
let ctxB: TenantContext;
let officerId: string;
let deptOwnerId: string;
const admin = () => ({ userId: A.adminUserId });
const officer = () => ({ userId: officerId });

const input = (over: Partial<IncidentCreate> = {}): IncidentCreate => ({
  title: 'Synthetic: unauthorised access to a test database',
  severity: 'HIGH',
  detected_at: at(-12).toISOString(),
  aware_at: at(-10).toISOString(),
  affected_principal_categories: [],
  data_element_ids: [],
  ...over,
});

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toMatchObject({ name: 'GovernanceError', code });
}

const open = (over: Partial<IncidentCreate> = {}) =>
  withTenant(ctxA, (db) => createIncident(db, ctxA, admin(), input(over), NOW));
const move = (id: string, to: IncidentStatus, reason?: string, now = NOW) =>
  withTenant(ctxA, (db) => transitionIncident(db, ctxA, officer(), id, to, reason, now));

/** Walks an incident to NOTIFYING. */
async function notifying() {
  const i = await open();
  for (const to of ['TRIAGE', 'CONFIRMED_BREACH', 'CONTAINED', 'NOTIFYING'] as const)
    await move(i.id, to);
  return i;
}

async function evidence(tenant: TestTenant) {
  return (
    await owner.evidence.create({
      data: {
        tenantId: tenant.tenantId,
        title: 'Delivery receipt',
        evidenceType: 'ATTESTATION',
        source: 'Portal',
        collectedAt: NOW,
        sha256: 'b'.repeat(64),
        status: 'ACCEPTED',
        submittedById: tenant.adminUserId,
      },
    })
  ).id;
}

/** Drafts, approves and sends one notification with a delivery reference. */
async function sendNotification(
  incidentId: string,
  audience: 'DATA_PROTECTION_BOARD' | 'DATA_PRINCIPALS',
  kind: 'INTIMATION' | 'DETAILED_REPORT',
) {
  const n = await withTenant(ctxA, (db) =>
    createNotification(db, ctxA, incidentId, {
      audience,
      kind,
      content_draft: 'Synthetic draft text',
    }),
  );
  await withTenant(ctxA, (db) =>
    transitionNotification(db, ctxA, officer(), incidentId, n.id, { to_status: 'APPROVED' }, NOW),
  );
  return withTenant(ctxA, (db) =>
    transitionNotification(
      db,
      ctxA,
      admin(),
      incidentId,
      n.id,
      { to_status: 'SENT', delivery_reference: 'ACK-0001' },
      NOW,
    ),
  );
}

beforeAll(async () => {
  owner = ownerClient();
  A = await createTestTenant(owner);
  B = await createTestTenant(owner);
  ctxA = await tenantContextFor(A.tenantId);
  ctxB = await tenantContextFor(B.tenantId);
  const o = await seedUser(owner);
  await seedMembership(owner, A.tenantId, o.id, 'PRIVACY_OFFICER');
  officerId = o.id;
  const d = await seedUser(owner);
  await seedMembership(owner, A.tenantId, d.id, 'DEPARTMENT_OWNER');
  deptOwnerId = d.id;
});

afterAll(async () => {
  await owner.$disconnect();
});

describe('awareness clock and the three tasks', () => {
  it('starts the clock at aware_at: the detailed report is due 72 h later', async () => {
    expect(REPORT_WINDOW_HOURS).toBe(72);
    const i = await open({ aware_at: at(-10).toISOString() });
    expect(i).toMatchObject({
      status: 'REPORTED',
      is_personal_data_breach: null,
      board_extension_until: null,
    });
    expect(i.detailed_report_due_at).toBe(at(62).toISOString()); // aware_at (-10 h) + 72 h
    expect(i.effective_report_due_at).toBe(i.detailed_report_due_at);
    expect(i.reference).toMatch(/^INC-20270105-[0-9A-F]{4}$/);
  });

  it('creates the immediate-notice task at once, the 72 h reminder, and a CERT-In task, in one step', async () => {
    const i = await open({ aware_at: at(-10).toISOString(), lead_user_id: deptOwnerId });
    const byTitle = Object.fromEntries(i.tasks.map((t) => [t.title, t]));
    expect(i.tasks).toHaveLength(3);
    expect(byTitle[INCIDENT_TASKS.immediate]).toMatchObject({
      status: 'OPEN',
      due_at: NOW.toISOString(),
    });
    expect(byTitle[INCIDENT_TASKS.report]).toMatchObject({
      status: 'OPEN',
      due_at: at(62).toISOString(),
    });
    expect(byTitle[INCIDENT_TASKS.certIn]).toMatchObject({ status: 'OPEN', due_at: null }); // no invented CERT-In deadline
    const assignees = await withTenant(ctxA, (db) =>
      db.task.findMany({
        where: { sourceId: i.id },
        select: { assigneeUserId: true, priority: true },
      }),
    );
    expect(assignees.every((t) => t.assigneeUserId === deptOwnerId)).toBe(true);
  });

  it('writes the incident.created event and an audit event with the severity only', async () => {
    const i = await open({ severity: 'CRITICAL' });
    const event = await withTenant(ctxA, (db) =>
      db.outboxEvent.findFirstOrThrow({
        where: { aggregateId: i.id, eventType: 'incident.created' },
      }),
    );
    expect(event.payload).toMatchObject({
      version: 1,
      data: { incident_id: i.id, severity: 'CRITICAL' },
    });
    const audit = await withTenant(ctxA, (db) =>
      db.auditEvent.findFirstOrThrow({
        where: { targetId: i.id },
        select: { action: true, metadata: true },
      }),
    );
    expect(audit).toEqual({ action: 'incident.created', metadata: { severity: 'CRITICAL' } });
  });

  it('refuses an awareness time in the future and cannot be edited afterwards', async () => {
    await expect(open({ aware_at: at(2).toISOString() })).rejects.toMatchObject({
      code: 'validation_failed',
      details: { errors: [{ field: 'aware_at', code: 'in_future' }] },
    });
    expect(incidentUpdateSchema.safeParse({ aware_at: at(-1).toISOString() }).success).toBe(false);
    expect(incidentUpdateSchema.safeParse({ detected_at: at(-1).toISOString() }).success).toBe(
      false,
    );
    expect(
      incidentUpdateSchema.safeParse({ detailed_report_due_at: at(90).toISOString() }).success,
    ).toBe(false);
  });

  it('the database itself refuses a deadline later than aware_at + 72 h, and half an extension', async () => {
    const i = await open();
    await expect(
      owner.incident.update({
        where: { tenantId_id: { tenantId: A.tenantId, id: i.id } },
        data: { detailedReportDueAt: at(90) },
      }),
    ).rejects.toThrow(/ck_incident_report_deadline/);
    await expect(
      owner.incident.update({
        where: { tenantId_id: { tenantId: A.tenantId, id: i.id } },
        data: { boardExtensionUntil: at(100) },
      }),
    ).rejects.toThrow(/ck_incident_extension_pair/);
  });

  it('rejects an unknown lead and an unknown data element', async () => {
    await expectCode(open({ lead_user_id: randomUUID() }), 'invalid_reference');
    await expectCode(open({ data_element_ids: [randomUUID()] }), 'invalid_reference');
  });
});

describe('workflow and determination', () => {
  it('walks reported, triage, confirmed breach, contained, notifying', async () => {
    const i = await open();
    expect((await move(i.id, 'TRIAGE')).status).toBe('TRIAGE');
    expect(await move(i.id, 'CONFIRMED_BREACH')).toMatchObject({ is_personal_data_breach: true });
    expect(await move(i.id, 'CONTAINED', undefined, at(3))).toMatchObject({
      contained_at: at(3).toISOString(),
    });
    expect((await move(i.id, 'NOTIFYING')).status).toBe('NOTIFYING');
    await expectCode(move(i.id, 'REPORTED'), 'invalid_state');
  });

  it('ruling out a breach needs a reason, is recorded, and cancels the open tasks', async () => {
    const i = await open();
    await move(i.id, 'TRIAGE');
    await expect(move(i.id, 'NOT_A_BREACH')).rejects.toMatchObject({ code: 'validation_failed' });
    const ruled = await move(i.id, 'NOT_A_BREACH', 'Synthetic: the data was already public');
    expect(ruled).toMatchObject({ status: 'NOT_A_BREACH', is_personal_data_breach: false });
    expect(ruled.tasks.every((t) => t.status === 'CANCELLED')).toBe(true);
    const actions = await withTenant(ctxA, (db) => listIncidentActions(db, i.id));
    expect(actions).toMatchObject([
      { action_type: 'DETERMINATION', description: 'Synthetic: the data was already public' },
    ]);
    expect((await move(i.id, 'CLOSED')).status).toBe('CLOSED');
  });

  it('cannot skip steps: no confirmation before triage, no close from triage', async () => {
    const i = await open();
    await expectCode(move(i.id, 'CONFIRMED_BREACH'), 'invalid_state');
    await move(i.id, 'TRIAGE');
    await expectCode(move(i.id, 'CLOSED'), 'invalid_state');
  });
});

describe('Board extension (T09)', () => {
  it('needs the Board reference and a reason, is audited, moves the reminder, and keeps the original deadline', async () => {
    expect(
      extensionSchema.safeParse({ board_extension_until: at(100).toISOString(), reason: 'x' })
        .success,
    ).toBe(false); // no reference
    expect(
      extensionSchema.safeParse({
        board_extension_until: at(100).toISOString(),
        board_extension_reference: 'REF-1',
      }).success,
    ).toBe(false); // no reason
    const i = await open({ aware_at: at(-10).toISOString() });
    const ext = await withTenant(ctxA, (db) =>
      recordExtension(
        db,
        ctxA,
        officer(),
        i.id,
        {
          board_extension_until: at(100).toISOString(),
          board_extension_reference: 'BOARD-REF-001',
          reason: 'Synthetic: forensic review under way',
        },
        NOW,
      ),
    );
    expect(ext).toMatchObject({
      board_extension_until: at(100).toISOString(),
      board_extension_reference: 'BOARD-REF-001',
      detailed_report_due_at: at(62).toISOString(), // the original 72 h deadline is untouched
      effective_report_due_at: at(100).toISOString(),
      aware_at: at(-10).toISOString(),
    });
    expect(ext.tasks.find((t) => t.title === INCIDENT_TASKS.report)?.due_at).toBe(
      at(100).toISOString(),
    );
    const actions = await withTenant(ctxA, (db) => listIncidentActions(db, i.id));
    expect(actions).toMatchObject([
      {
        action_type: 'EXTENSION_GRANTED',
        description: 'Synthetic: forensic review under way',
        actor_id: officerId,
      },
    ]);
    const audit = await withTenant(ctxA, (db) =>
      db.auditEvent.findFirstOrThrow({
        where: { targetId: i.id, action: 'incident.extension_recorded' },
        select: { metadata: true },
      }),
    );
    expect(audit.metadata).toEqual({ has_reference: true });
  });

  it('must end after the current deadline, can be extended again, and not once closed', async () => {
    const i = await open({ aware_at: at(-10).toISOString() });
    const ask = (hours: number) =>
      withTenant(ctxA, (db) =>
        recordExtension(
          db,
          ctxA,
          officer(),
          i.id,
          {
            board_extension_until: at(hours).toISOString(),
            board_extension_reference: 'REF',
            reason: 'r',
          },
          NOW,
        ),
      );
    await expect(ask(60)).rejects.toMatchObject({
      code: 'validation_failed',
      details: { errors: [{ code: 'not_after_current_deadline' }] },
    });
    await ask(100);
    await expect(ask(90)).rejects.toMatchObject({ code: 'validation_failed' });
    expect((await ask(120)).effective_report_due_at).toBe(at(120).toISOString());
    const ruled = await open();
    await move(ruled.id, 'TRIAGE');
    await move(ruled.id, 'NOT_A_BREACH', 'Synthetic reason');
    await expectCode(
      withTenant(ctxA, (db) =>
        recordExtension(
          db,
          ctxA,
          officer(),
          ruled.id,
          {
            board_extension_until: at(200).toISOString(),
            board_extension_reference: 'REF',
            reason: 'r',
          },
          NOW,
        ),
      ),
      'invalid_state',
    );
  });
});

describe('notifications: drafts are not submissions, delivery needs proof', () => {
  it('a draft needs text to be approved; SENT needs a send time and delivery proof', async () => {
    const i = await open();
    const empty = await withTenant(ctxA, (db) =>
      createNotification(db, ctxA, i.id, { audience: 'DATA_PROTECTION_BOARD', kind: 'INTIMATION' }),
    );
    expect(empty.status).toBe('DRAFT');
    await expect(
      withTenant(ctxA, (db) =>
        transitionNotification(db, ctxA, officer(), i.id, empty.id, { to_status: 'APPROVED' }, NOW),
      ),
    ).rejects.toMatchObject({
      details: { errors: [{ field: 'content_draft', code: 'required' }] },
    });

    const n = await withTenant(ctxA, (db) =>
      createNotification(db, ctxA, i.id, {
        audience: 'DATA_PRINCIPALS',
        kind: 'INTIMATION',
        content_draft: 'Synthetic draft',
      }),
    );
    await expectCode(
      withTenant(ctxA, (db) =>
        transitionNotification(
          db,
          ctxA,
          admin(),
          i.id,
          n.id,
          { to_status: 'SENT', delivery_reference: 'X' },
          NOW,
        ),
      ),
      'invalid_state',
    ); // not approved
    await withTenant(ctxA, (db) =>
      transitionNotification(db, ctxA, officer(), i.id, n.id, { to_status: 'APPROVED' }, NOW),
    );
    await expect(
      withTenant(ctxA, (db) =>
        transitionNotification(db, ctxA, admin(), i.id, n.id, { to_status: 'SENT' }, NOW),
      ),
    ).rejects.toMatchObject({
      details: { errors: [{ field: 'delivery_reference', code: 'delivery_proof_required' }] },
    });
    await expect(
      withTenant(ctxA, (db) =>
        transitionNotification(
          db,
          ctxA,
          admin(),
          i.id,
          n.id,
          { to_status: 'SENT', delivery_reference: 'ACK', sent_at: at(5).toISOString() },
          NOW,
        ),
      ),
    ).rejects.toMatchObject({ details: { errors: [{ code: 'in_future' }] } });
    const sent = await withTenant(ctxA, (db) =>
      transitionNotification(
        db,
        ctxA,
        admin(),
        i.id,
        n.id,
        { to_status: 'SENT', delivery_reference: 'ACK-7788', sent_at: at(-1).toISOString() },
        NOW,
      ),
    );
    expect(sent).toMatchObject({
      status: 'SENT',
      sent_by_id: A.adminUserId,
      delivery_reference: 'ACK-7788',
      approved_by_id: officerId,
    });
    await expectCode(
      withTenant(ctxA, (db) =>
        transitionNotification(db, ctxA, admin(), i.id, n.id, { to_status: 'FAILED' }, NOW),
      ),
      'invalid_state',
    ); // sent is final
  });

  it('evidence can be the delivery proof, but not unusable or foreign evidence; a failed send can be retried', async () => {
    const i = await open();
    const n = await withTenant(ctxA, (db) =>
      createNotification(db, ctxA, i.id, {
        audience: 'CERT_IN',
        kind: 'UPDATE',
        content_draft: 'Synthetic',
      }),
    );
    await withTenant(ctxA, (db) =>
      transitionNotification(db, ctxA, officer(), i.id, n.id, { to_status: 'APPROVED' }, NOW),
    );
    await withTenant(ctxA, (db) =>
      transitionNotification(db, ctxA, admin(), i.id, n.id, { to_status: 'FAILED' }, NOW),
    );
    await withTenant(ctxA, (db) =>
      transitionNotification(db, ctxA, officer(), i.id, n.id, { to_status: 'APPROVED' }, NOW),
    );
    const foreign = await evidence(B);
    await expectCode(
      withTenant(ctxA, (db) =>
        transitionNotification(
          db,
          ctxA,
          admin(),
          i.id,
          n.id,
          { to_status: 'SENT', delivery_evidence_id: foreign },
          NOW,
        ),
      ),
      'invalid_reference',
    );
    const proof = await evidence(A);
    const sent = await withTenant(ctxA, (db) =>
      transitionNotification(
        db,
        ctxA,
        admin(),
        i.id,
        n.id,
        { to_status: 'SENT', delivery_evidence_id: proof },
        NOW,
      ),
    );
    expect(sent).toMatchObject({
      status: 'SENT',
      delivery_evidence_id: proof,
      delivery_reference: null,
    });
  });

  it('sending to the Board completes the matching task', async () => {
    const i = await open();
    await sendNotification(i.id, 'DATA_PROTECTION_BOARD', 'INTIMATION');
    let tasks = (await withTenant(ctxA, (db) => getIncident(db, i.id))).tasks;
    expect(tasks.find((t) => t.title === INCIDENT_TASKS.immediate)?.status).toBe('DONE');
    expect(tasks.find((t) => t.title === INCIDENT_TASKS.report)?.status).toBe('OPEN');
    await sendNotification(i.id, 'DATA_PROTECTION_BOARD', 'DETAILED_REPORT');
    tasks = (await withTenant(ctxA, (db) => getIncident(db, i.id))).tasks;
    expect(tasks.find((t) => t.title === INCIDENT_TASKS.report)?.status).toBe('DONE');
    expect(await withTenant(ctxA, (db) => listNotifications(db, i.id))).toHaveLength(2);
  });
});

describe('closing a confirmed breach', () => {
  it('is refused until the CERT-In assessment, delivery proof and the Board detailed report are in place', async () => {
    const i = await notifying();
    await expect(move(i.id, 'CLOSED')).rejects.toMatchObject({
      details: {
        errors: [
          { code: 'cert_in_assessment_required' },
          { code: 'board_detailed_report_not_sent' },
        ],
      },
    });

    await withTenant(ctxA, (db) =>
      updateIncident(
        db,
        ctxA,
        admin(),
        i.id,
        {
          cert_in_applicable: false,
          cert_in_assessment_notes: 'Synthetic: not a qualifying cyber incident',
        },
        NOW,
      ),
    );
    const certTask = (await withTenant(ctxA, (db) => getIncident(db, i.id))).tasks.find(
      (t) => t.title === INCIDENT_TASKS.certIn,
    );
    expect(certTask?.status).toBe('DONE');

    const draft = await withTenant(ctxA, (db) =>
      createNotification(db, ctxA, i.id, {
        audience: 'DATA_PRINCIPALS',
        kind: 'INTIMATION',
        content_draft: 'Synthetic',
      }),
    );
    await expect(move(i.id, 'CLOSED')).rejects.toMatchObject({
      details: {
        errors: [{ code: 'unsent_notifications' }, { code: 'board_detailed_report_not_sent' }],
      },
    });
    expect(draft.status).toBe('DRAFT');
  });

  it('closes once every gate is met, and then nothing can be added', async () => {
    const i = await notifying();
    await withTenant(ctxA, (db) =>
      updateIncident(db, ctxA, admin(), i.id, { cert_in_applicable: true }, NOW),
    );
    await sendNotification(i.id, 'DATA_PROTECTION_BOARD', 'DETAILED_REPORT');
    await sendNotification(i.id, 'DATA_PRINCIPALS', 'INTIMATION');
    const closed = await move(i.id, 'CLOSED', undefined, at(80));
    expect(closed).toMatchObject({ status: 'CLOSED', closed_at: at(80).toISOString() });
    await expectCode(
      withTenant(ctxA, (db) => updateIncident(db, ctxA, admin(), i.id, { title: 'x' })),
      'invalid_state',
    );
    await expectCode(
      withTenant(ctxA, (db) =>
        addIncidentAction(db, ctxA, admin(), i.id, {
          action_type: 'NOTE',
          description: 'late note',
        }),
      ),
      'invalid_state',
    );
    await expectCode(
      withTenant(ctxA, (db) =>
        createNotification(db, ctxA, i.id, { audience: 'OTHER_AUTHORITY', kind: 'UPDATE' }),
      ),
      'invalid_state',
    );
  });
});

describe('actions and tenant isolation', () => {
  it('logs actions with evidence and lists them in order', async () => {
    const i = await open();
    const proof = await evidence(A);
    await withTenant(ctxA, (db) =>
      addIncidentAction(
        db,
        ctxA,
        admin(),
        i.id,
        {
          action_type: 'CONTAINMENT',
          description: 'Synthetic: disabled the account',
          evidence_id: proof,
        },
        at(1),
      ),
    );
    await withTenant(ctxA, (db) =>
      addIncidentAction(
        db,
        ctxA,
        admin(),
        i.id,
        { action_type: 'INVESTIGATION', description: 'Synthetic: reviewed access logs' },
        at(2),
      ),
    );
    expect(
      (await withTenant(ctxA, (db) => listIncidentActions(db, i.id))).map((a) => a.action_type),
    ).toEqual(['CONTAINMENT', 'INVESTIGATION']);
    await expectCode(
      withTenant(ctxA, (db) =>
        addIncidentAction(db, ctxA, admin(), i.id, {
          action_type: 'NOTE',
          description: 'x',
          evidence_id: randomUUID(),
        }),
      ),
      'invalid_reference',
    );
    const audit = await withTenant(ctxA, (db) =>
      db.auditEvent.findMany({
        where: { targetId: i.id, action: 'incident.action_added' },
        select: { metadata: true },
      }),
    );
    expect(JSON.stringify(audit)).not.toContain('disabled the account');
  });

  it("another tenant cannot read, edit, move, extend or notify on this tenant's incident", async () => {
    const i = await open();
    const b = { userId: B.adminUserId };
    await expectCode(
      withTenant(ctxB, (db) => getIncident(db, i.id)),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) => updateIncident(db, ctxB, b, i.id, { title: 'x' })),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) => transitionIncident(db, ctxB, b, i.id, 'TRIAGE', undefined, NOW)),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) =>
        recordExtension(
          db,
          ctxB,
          b,
          i.id,
          {
            board_extension_until: at(200).toISOString(),
            board_extension_reference: 'R',
            reason: 'r',
          },
          NOW,
        ),
      ),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) =>
        createNotification(db, ctxB, i.id, { audience: 'DATA_PRINCIPALS', kind: 'UPDATE' }),
      ),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) => listIncidentActions(db, i.id)),
      'not_found',
    );
    expect(
      (await withTenant(ctxB, (db) => listIncidents(db, { cursor: null, limit: 100 }))).data.map(
        (x) => x.id,
      ),
    ).not.toContain(i.id);
    // A notification of tenant A is not reachable through tenant B's own incident either.
    const own = await withTenant(ctxB, (db) => createIncident(db, ctxB, b, input(), NOW));
    const n = await withTenant(ctxA, (db) =>
      createNotification(db, ctxA, i.id, { audience: 'DATA_PRINCIPALS', kind: 'UPDATE' }),
    );
    await expectCode(
      withTenant(ctxB, (db) =>
        transitionNotification(db, ctxB, b, own.id, n.id, { to_status: 'APPROVED' }, NOW),
      ),
      'not_found',
    );
  });
});

describe('route permissions', () => {
  const routes = createGovernanceRoutes({ storage: () => createMemoryStorage() }).filter((r) =>
    r.path.startsWith('/api/v1/incidents'),
  );
  const find = (method: string, path: string) =>
    routes.find((r) => r.method === method && r.path === path)!;

  function ctxFor(role: MembershipRole, userId: string = randomUUID()) {
    return {
      kind: 'tenant' as const,
      requestId: randomUUID(),
      session: {
        userId,
        sessionId: randomUUID(),
        sessionToken: 't',
        email: 'x@example.test',
        emailVerified: true,
        twoFactorEnabled: true,
        mfa: true,
        activeTenantId: A.tenantId,
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 3_600_000),
      },
      db: ctxA,
      tenantId: A.tenantId,
      userId,
      membershipId: randomUUID(),
      role,
      scopes: role === 'AUDITOR' ? [{ type: 'AUDIT' as const, value: randomUUID() }] : [],
      tenantStatus: 'ACTIVE' as const,
      billing: billingWith(['module.incidents']),
      support: null,
      mfa: true,
    };
  }
  type Handler = (a: unknown) => Promise<{ status?: number; body: unknown }>;
  const call = (
    r: { handler: unknown },
    ctx: unknown,
    params: Record<string, string>,
    body?: unknown,
  ) =>
    (r.handler as Handler)({
      ctx,
      params,
      body,
      query: new URLSearchParams(),
      request: new Request('http://localhost/x', { headers: { 'idempotency-key': randomUUID() } }),
    });

  it('has 11 routes on the incidents module', () => {
    expect(routes).toHaveLength(11);
    for (const r of routes) {
      expect(r.auth).toBe('tenant');
      expect('permission' in r && r.permission.module).toBe('incidents');
    }
  });

  it('anyone who contributes can report; approving, extending and closing need approve; auditors read; consultants have no access', () => {
    expect(can(ctxFor('DEPARTMENT_OWNER'), 'create', { module: 'incidents' }).allowed).toBe(true);
    expect(can(ctxFor('DEPARTMENT_OWNER'), 'approve', { module: 'incidents' }).allowed).toBe(false);
    expect(can(ctxFor('PRIVACY_OFFICER'), 'approve', { module: 'incidents' }).allowed).toBe(true);
    expect(can(ctxFor('AUDITOR'), 'read', { module: 'incidents' }).allowed).toBe(true);
    expect(can(ctxFor('AUDITOR'), 'update', { module: 'incidents' }).allowed).toBe(false);
    expect(can(ctxFor('CONSULTANT'), 'read', { module: 'incidents' }).allowed).toBe(false);
    expect(find('POST', '/api/v1/incidents/:id/extension')).toBeDefined();
    const ext = find('POST', '/api/v1/incidents/:id/extension');
    expect('permission' in ext && ext.permission.action).toBe('approve');
  });

  it('a department owner can report and work their own incident, but cannot rule on it or close it', async () => {
    const reported = await call(
      find('POST', '/api/v1/incidents'),
      ctxFor('DEPARTMENT_OWNER', deptOwnerId),
      {},
      input({
        lead_user_id: deptOwnerId,
        detected_at: new Date(Date.now() - 2 * HOUR).toISOString(),
        aware_at: new Date(Date.now() - HOUR).toISOString(),
      }),
    );
    expect(reported.status).toBe(201);
    const id = (reported.body as { id: string }).id;
    await expect(
      call(
        find('POST', '/api/v1/incidents/:id/transitions'),
        ctxFor('DEPARTMENT_OWNER', deptOwnerId),
        { id },
        { to_status: 'TRIAGE' },
      ),
    ).resolves.toMatchObject({ body: { status: 'TRIAGE' } });
    await expect(
      call(
        find('POST', '/api/v1/incidents/:id/transitions'),
        ctxFor('DEPARTMENT_OWNER', deptOwnerId),
        { id },
        { to_status: 'CONFIRMED_BREACH' },
      ),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      call(
        find('POST', '/api/v1/incidents/:id/transitions'),
        ctxFor('PRIVACY_OFFICER', officerId),
        { id },
        { to_status: 'CONFIRMED_BREACH' },
      ),
    ).resolves.toMatchObject({ body: { status: 'CONFIRMED_BREACH' } });
    // Someone else's incident is out of scope for a department owner.
    const other = await open();
    await expect(
      call(find('GET', '/api/v1/incidents/:id'), ctxFor('DEPARTMENT_OWNER', deptOwnerId), {
        id: other.id,
      }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('a rule violation returns 422 with field and code only, and a bad notification id is 404', async () => {
    const i = await open();
    const bad = await call(
      find('POST', '/api/v1/incidents/:id/transitions'),
      ctxFor('PRIVACY_OFFICER', officerId),
      { id: i.id },
      { to_status: 'TRIAGE' },
    );
    expect(bad.body).toMatchObject({ status: 'TRIAGE' });
    const res = await call(
      find('POST', '/api/v1/incidents/:id/transitions'),
      ctxFor('PRIVACY_OFFICER', officerId),
      { id: i.id },
      { to_status: 'NOT_A_BREACH' },
    );
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({
      error: { code: 'validation_failed', details: { errors: [{ field: 'reason' }] } },
    });
    await expect(
      call(
        find('POST', '/api/v1/incidents/:id/notifications/:notificationId/transitions'),
        ctxFor('PRIVACY_OFFICER', officerId),
        { id: i.id, notificationId: 'nope' },
        { to_status: 'APPROVED' },
      ),
    ).rejects.toMatchObject({ status: 404 });
  });
});
