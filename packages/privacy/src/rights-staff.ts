/**
 * M15 staff side: intake, list, detail and guarded actions for rights requests.
 *
 * Authorisation: PRIVACY_OFFICER and CLIENT_ADMIN work every request; a DEPARTMENT_OWNER sees and acts
 * on requests assigned to them only (start, approve_action, escalate). Every action is one
 * transaction: the new state, a privacy_request_events row, an audit event (ids and enums) and the
 * `privacy_request.status_changed` outbox event. Free text is sealed (see case-support.ts).
 */
import { HttpError, defineRoute, forbidden, notFound, parsePage, toPage } from '@dpdp/auth';
import { normaliseEmail } from '@dpdp/crypto';
import { withTenant, writeAuditEvent, type Prisma, type TenantDb } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import { z } from 'zod';
import { applyCaseAction, RIGHTS, type CaseInput, type RightsAction } from './case-machine.js';
import {
  authoriseModule,
  authoriseObject,
  decBytes,
  emit,
  encBytes,
  isOverdue,
  recordResponse,
  rightsDueAt,
  seal,
  unseal,
  withReference,
} from './case-support.js';
import type { PrivacyRuntime } from './runtime.js';
import { iso, requireId } from './util.js';
import { emailSubjectRefs } from './verify.js';

const MODULE = 'privacy_requests' as const;
const STATUSES = [
  'RECEIVED',
  'IDENTITY_PENDING',
  'VERIFIED',
  'ASSIGNED',
  'IN_PROGRESS',
  'ACTION_APPROVED',
  'REFUSED',
  'RESPONDED',
  'CLOSED',
] as const;
const TYPES = ['ACCESS', 'CORRECTION', 'COMPLETION', 'UPDATING', 'ERASURE', 'NOMINATION'] as const;
/** Statuses in which a due date no longer counts as missed (the answer has been given). */
const DONE = ['RESPONDED', 'CLOSED'];
/** What a DEPARTMENT_OWNER may do on a request assigned to them. */
const DEPARTMENT_ACTIONS: ReadonlySet<string> = new Set(['start', 'approve_action', 'escalate']);

// The router gate. A DEPARTMENT_OWNER has no module-level read, so the gate lets any ACTIVE member
// (with MFA where the role needs it) reach the handler, whose first act is the real decision.
const GATE_READ = { action: 'read', module: MODULE, ownData: true } as const;
const GATE_UPDATE = { action: 'update', module: MODULE, ownData: true } as const;
const GATE_CREATE = { action: 'create', module: MODULE } as const;

const text = (max: number) => z.string().trim().min(1).max(max);
const intakeBody = z
  .object({
    type: z.enum(TYPES),
    channel: z.enum(['EMAIL', 'PHONE', 'POST', 'IN_PERSON']),
    requester_name: text(200),
    requester_email: z.email().max(254).optional(),
    requester_phone: z.string().trim().min(3).max(32).optional(),
    details: text(5000).optional(),
    nomination_id: z.uuid().optional(),
  })
  .strict()
  .refine((v) => v.requester_email || v.requester_phone, {
    message: 'requester_email or requester_phone is required',
  });

const updateBody = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('verify_identity'),
      method: z.enum(['DOCUMENT_REVIEW', 'MANUAL_OTHER']),
      note: text(2000),
    })
    .strict(),
  z.object({ action: z.literal('assign'), assignee_user_id: z.uuid() }).strict(),
  z.object({ action: z.literal('start') }).strict(),
  z.object({ action: z.literal('approve_action'), summary: text(2000) }).strict(),
  z.object({ action: z.literal('refuse'), reason: z.string().trim().min(20).max(2000) }).strict(),
  z.object({ action: z.literal('respond'), message: text(5000) }).strict(),
  z.object({ action: z.literal('close') }).strict(),
  z.object({ action: z.literal('reopen'), reason: text(2000) }).strict(),
  z
    .object({ action: z.literal('escalate'), reason: z.string().trim().max(2000).optional() })
    .strict(),
]);
type UpdateBody = z.infer<typeof updateBody>;

type Row = {
  id: string;
  reference: string;
  type: Schemas['PrivacyRequestType'];
  status: Schemas['PrivacyRequestStatus'];
  channel: Schemas['PrivacyRequestSummary']['channel'];
  receivedAt: Date;
  dueAt: Date | null;
  isEscalated: boolean;
  assigneeUserId: string | null;
  reopenCount: number;
};

export const summaryBody = (r: Row, now = new Date()): Schemas['PrivacyRequestSummary'] => ({
  id: r.id,
  reference: r.reference,
  type: r.type,
  status: r.status,
  channel: r.channel,
  received_at: iso(r.receivedAt),
  due_at: r.dueAt ? iso(r.dueAt) : null,
  sla_configured: r.dueAt !== null,
  is_overdue: isOverdue(r.dueAt, r.status, DONE, now),
  is_escalated: r.isEscalated,
  assignee_user_id: r.assigneeUserId,
  reopen_count: r.reopenCount,
});

function toInput(body: UpdateBody): CaseInput<RightsAction> {
  switch (body.action) {
    case 'assign':
      return { action: 'assign', assigneeUserId: body.assignee_user_id };
    case 'refuse':
    case 'reopen':
      return { action: body.action, reason: body.reason };
    case 'escalate':
      return { action: 'escalate', reason: body.reason ?? null };
    default:
      return { action: body.action };
  }
}

function enumQuery<T extends readonly [string, ...string[]]>(
  query: URLSearchParams,
  name: string,
  values: T,
): T[number] | undefined {
  const raw = query.get(name);
  if (raw === null) return undefined;
  const parsed = z.enum(values).safeParse(raw);
  if (!parsed.success) throw new HttpError(400, 'invalid_query', `${name} is invalid`);
  return parsed.data;
}

export function rightsStaffRoutes(rt: PrivacyRuntime) {
  const intake = defineRoute({
    method: 'POST',
    path: '/api/v1/privacy-requests',
    auth: 'tenant',
    permission: GATE_CREATE,
    body: intakeBody,
    handler: async ({ ctx, body }) => {
      const cipher = rt.cipher();
      const tenantId = ctx.tenantId;
      const email = body.requester_email ? normaliseEmail(body.requester_email) : null;
      const row = await withReference('PR', (reference) =>
        withTenant(ctx.db, async (db) => {
          const now = new Date();
          let subjectId: string | null = null;
          let nominationId: string | null = null;
          if (body.nomination_id) {
            // A nominee acting for the principal (S14): staff-entered after reviewing the documents.
            const nomination = await db.nomination.findFirst({
              where: { id: body.nomination_id, tenantId, status: 'ACTIVE' },
              select: { id: true, subjectId: true },
            });
            if (!nomination) {
              throw new HttpError(
                400,
                'invalid_nomination',
                'nomination_id is not an active nomination',
              );
            }
            subjectId = nomination.subjectId;
            nominationId = nomination.id;
          }
          const refs = email ? emailSubjectRefs(rt.hasher, email) : null;
          if (!subjectId && refs) {
            const subject = await db.subject.findFirst({
              where: { tenantId, OR: refs.refs.map((r) => ({ refType: r.t, refHash: r.h })) },
              select: { id: true },
            });
            subjectId = subject?.id ?? null;
          }
          const created = await db.privacyRequest.create({
            data: {
              tenantId,
              reference,
              type: body.type,
              status: 'IDENTITY_PENDING',
              channel: body.channel,
              subjectId,
              nominationId,
              requesterNameEnc: await encBytes(
                cipher,
                tenantId,
                'privacy_requests.requester_name_enc',
                body.requester_name,
              ),
              ...(email
                ? {
                    requesterEmailEnc: await encBytes(
                      cipher,
                      tenantId,
                      'privacy_requests.requester_email_enc',
                      email,
                    ),
                    requesterEmailHash: refs!.sub,
                  }
                : {}),
              ...(body.requester_phone
                ? {
                    requesterPhoneEnc: await encBytes(
                      cipher,
                      tenantId,
                      'privacy_requests.requester_phone_enc',
                      body.requester_phone,
                    ),
                  }
                : {}),
              ...(body.details
                ? {
                    detailsEnc: await encBytes(
                      cipher,
                      tenantId,
                      'privacy_requests.details_enc',
                      body.details,
                    ),
                  }
                : {}),
              receivedAt: now,
              dueAt: await rightsDueAt(db, tenantId, now),
            },
          });
          const actor = { actorType: ctx.db.actorType, actorId: ctx.db.actorId };
          await db.privacyRequestEvent.createMany({
            data: [
              {
                tenantId,
                requestId: created.id,
                fromStatus: null,
                toStatus: 'RECEIVED',
                eventType: 'CREATED',
                ...actor,
              },
              {
                tenantId,
                requestId: created.id,
                fromStatus: 'RECEIVED',
                toStatus: 'IDENTITY_PENDING',
                eventType: 'TRANSITION',
                ...actor,
              },
            ],
          });
          await emit(
            db,
            ctx.db,
            'privacy_request.created',
            'privacy_request',
            created.id,
            subjectId,
            {
              case_id: created.id,
              case_type: created.type,
              due_at: created.dueAt ? iso(created.dueAt) : null,
            },
          );
          await emit(
            db,
            ctx.db,
            'privacy_request.status_changed',
            'privacy_request',
            created.id,
            subjectId,
            {
              case_id: created.id,
              from_status: 'RECEIVED',
              to_status: 'IDENTITY_PENDING',
            },
          );
          await writeAuditEvent(db, ctx.db, {
            action: 'privacy_request.created',
            targetType: 'privacy_request',
            targetId: created.id,
            metadata: {
              requestType: created.type,
              channel: body.channel,
              slaConfigured: created.dueAt !== null,
            },
          });
          return created;
        }),
      );
      return { status: 201, body: summaryBody(row) };
    },
  });

  const list = defineRoute({
    method: 'GET',
    path: '/api/v1/privacy-requests',
    auth: 'tenant',
    permission: GATE_READ,
    handler: async ({ ctx, query }) => {
      const scope = authoriseModule(ctx, 'read', MODULE);
      const page = parsePage(query);
      const status = enumQuery(query, 'status', STATUSES);
      const type = enumQuery(query, 'type', TYPES);
      const assignee = query.get('assignee');
      if (assignee !== null && !z.uuid().safeParse(assignee).success) {
        throw new HttpError(400, 'invalid_query', 'assignee is invalid');
      }
      const overdue = query.get('overdue');
      if (overdue !== null && overdue !== 'true' && overdue !== 'false') {
        throw new HttpError(400, 'invalid_query', 'overdue must be true or false');
      }
      const now = new Date();
      const done = DONE as (typeof STATUSES)[number][];
      const and: Prisma.PrivacyRequestWhereInput[] = [];
      if (status) and.push({ status });
      if (type) and.push({ type });
      if (overdue === 'true') and.push({ dueAt: { lt: now } }, { status: { notIn: done } });
      if (overdue === 'false') {
        and.push({ OR: [{ dueAt: null }, { dueAt: { gte: now } }, { status: { in: done } }] });
      }
      const where: Prisma.PrivacyRequestWhereInput = {
        tenantId: ctx.tenantId,
        // A department owner's own assignments always win over a requested assignee filter.
        ...(scope.assigneeUserId
          ? { assigneeUserId: scope.assigneeUserId }
          : assignee
            ? { assigneeUserId: assignee }
            : {}),
        AND: and,
      };
      const rows = await withTenant(ctx.db, (db) =>
        db.privacyRequest.findMany({
          where,
          orderBy: { id: 'desc' },
          take: page.limit + 1,
          ...(page.cursor ? { cursor: { id: page.cursor }, skip: 1 } : {}),
        }),
      );
      const out = toPage(rows, page.limit, (r) => r.id);
      const body: Schemas['PrivacyRequestList'] = {
        data: out.data.map((r) => summaryBody(r, now)),
        next_cursor: out.next_cursor,
      };
      return { body };
    },
  });

  const detail = defineRoute({
    method: 'GET',
    path: '/api/v1/privacy-requests/:id',
    auth: 'tenant',
    permission: GATE_READ,
    handler: async ({ ctx, params }) => {
      const id = requireId(params.id);
      authoriseModule(ctx, 'read', MODULE);
      const cipher = rt.cipher();
      const tenantId = ctx.tenantId;
      const body = await withTenant(ctx.db, async (db) => {
        const r = await db.privacyRequest.findFirst({
          where: { id, tenantId },
          include: {
            events: { orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] },
            actions: { orderBy: [{ performedAt: 'asc' }, { id: 'asc' }] },
            identityVerifications: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
            communications: { orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] },
          },
        });
        if (!r) throw notFound();
        authoriseObject(ctx, 'read', MODULE, r.assigneeUserId);
        const out: Schemas['PrivacyRequestDetail'] = {
          ...summaryBody(r),
          details: await decBytes(cipher, tenantId, 'privacy_requests.details_enc', r.detailsEnc),
          requester: {
            name: await decBytes(
              cipher,
              tenantId,
              'privacy_requests.requester_name_enc',
              r.requesterNameEnc,
            ),
            email: await decBytes(
              cipher,
              tenantId,
              'privacy_requests.requester_email_enc',
              r.requesterEmailEnc,
            ),
            phone: await decBytes(
              cipher,
              tenantId,
              'privacy_requests.requester_phone_enc',
              r.requesterPhoneEnc,
            ),
          },
          verified_at: r.verifiedAt ? iso(r.verifiedAt) : null,
          responded_at: r.respondedAt ? iso(r.respondedAt) : null,
          closed_at: r.closedAt ? iso(r.closedAt) : null,
          refusal_reason: await unseal(
            cipher,
            tenantId,
            'privacy_requests.refusal_reason',
            r.refusalReason,
          ),
          events: await Promise.all(
            r.events.map(async (e) => ({
              id: e.id,
              event_type: e.eventType,
              from_status: e.fromStatus,
              to_status: e.toStatus,
              actor_type: e.actorType,
              actor_id: e.actorId,
              note: await unseal(cipher, tenantId, 'privacy_request_events.note', e.note),
              occurred_at: iso(e.occurredAt),
            })),
          ),
          actions: await Promise.all(
            r.actions.map(async (a) => ({
              id: a.id,
              action_type: a.actionType,
              description: await unseal(
                cipher,
                tenantId,
                'privacy_request_actions.description',
                a.description,
              ),
              performed_by_id: a.performedById,
              performed_at: iso(a.performedAt),
            })),
          ),
          identity_verifications: await Promise.all(
            r.identityVerifications.map(async (v) => ({
              id: v.id,
              method: v.method,
              status: v.status,
              verified_at: v.verifiedAt ? iso(v.verifiedAt) : null,
              notes: await unseal(cipher, tenantId, 'identity_verifications.notes', v.notes),
            })),
          ),
          communications: await Promise.all(
            r.communications.map(async (m) => ({
              id: m.id,
              direction: m.direction,
              subject_line: m.subjectLine,
              body: await decBytes(cipher, tenantId, 'communications.body_enc', m.bodyEnc),
              occurred_at: iso(m.occurredAt),
            })),
          ),
        };
        // Every read that decrypts personal data leaves an audit row (ids and counts only).
        await writeAuditEvent(db, ctx.db, {
          action: 'privacy_request.read_decrypted',
          targetType: 'privacy_request',
          targetId: id,
          metadata: { communicationCount: r.communications.length, eventCount: r.events.length },
        });
        return out;
      });
      return { body };
    },
  });

  const patch = defineRoute({
    method: 'PATCH',
    path: '/api/v1/privacy-requests/:id',
    auth: 'tenant',
    permission: GATE_UPDATE,
    body: updateBody,
    handler: async ({ ctx, params, body }) => {
      const id = requireId(params.id);
      authoriseModule(ctx, 'update', MODULE);
      const cipher = rt.cipher();
      const tenantId = ctx.tenantId;
      const row = await withTenant(ctx.db, async (db) => {
        const cur = await db.privacyRequest.findFirst({ where: { id, tenantId } });
        if (!cur) throw notFound();
        authoriseObject(ctx, 'update', MODULE, cur.assigneeUserId);
        if (ctx.role === 'DEPARTMENT_OWNER' && !DEPARTMENT_ACTIONS.has(body.action)) {
          throw forbidden('role_not_permitted');
        }
        const result = applyCaseAction(
          RIGHTS,
          {
            status: cur.status,
            assigneeUserId: cur.assigneeUserId,
            reopenCount: cur.reopenCount,
            isEscalated: cur.isEscalated,
          },
          toInput(body),
        );
        if (!result.ok) {
          const bad = result.code === 'reason_required' || result.code === 'assignee_required';
          throw new HttpError(bad ? 400 : 409, result.code, result.message);
        }
        if (body.action === 'assign') await requireAssignee(db, tenantId, body.assignee_user_id);

        const now = new Date();
        const { next, event } = result;
        const data: Prisma.PrivacyRequestUncheckedUpdateManyInput = {
          status: next.status,
          assigneeUserId: next.assigneeUserId,
          reopenCount: next.reopenCount,
          isEscalated: next.isEscalated,
        };

        switch (body.action) {
          case 'verify_identity':
            data.verifiedAt = now;
            await db.identityVerification.create({
              data: {
                tenantId,
                requestId: id,
                method: body.method,
                status: 'VERIFIED',
                verifiedAt: now,
                verifiedById: ctx.userId,
                notes: await seal(cipher, tenantId, 'identity_verifications.notes', body.note),
              },
            });
            break;
          case 'approve_action':
            await db.privacyRequestAction.create({
              data: {
                tenantId,
                requestId: id,
                actionType:
                  cur.type === 'ERASURE' ? 'ERASURE_HANDOFF_QUEUED' : `${cur.type}_APPROVED`,
                description: (await seal(
                  cipher,
                  tenantId,
                  'privacy_request_actions.description',
                  body.summary,
                ))!,
                performedById: ctx.userId,
              },
            });
            if (cur.type === 'ERASURE') {
              // Hand-off to D3 (M23). D2 writes none of D3's tables; erasure is executed there.
              await emit(
                db,
                ctx.db,
                'privacy_request.erasure_approved',
                'privacy_request',
                id,
                cur.subjectId,
                {
                  case_id: id,
                  case_type: 'ERASURE',
                  subject_id: cur.subjectId,
                },
              );
            }
            break;
          case 'refuse':
            data.refusalReason = await seal(
              cipher,
              tenantId,
              'privacy_requests.refusal_reason',
              body.reason,
            );
            break;
          case 'respond':
            data.respondedAt = now;
            await recordResponse(db, ctx.db, cipher, {
              kind: 'privacy_request',
              caseId: id,
              reference: cur.reference,
              message: body.message,
              email: {
                enc: cur.requesterEmailEnc,
                hash: cur.requesterEmailHash,
                column: 'privacy_requests.requester_email_enc',
              },
            });
            break;
          case 'close':
            data.closedAt = now;
            break;
          case 'reopen':
            data.closedAt = null;
            break;
          default:
            break;
        }

        // Compare-and-set on updatedAt: two staff acting at once cannot both win.
        const done = await db.privacyRequest.updateMany({
          where: { id, tenantId, updatedAt: cur.updatedAt },
          data,
        });
        if (done.count !== 1) {
          throw new HttpError(
            409,
            'concurrent_update',
            'The request changed. Reload and try again.',
          );
        }
        await db.privacyRequestEvent.create({
          data: {
            tenantId,
            requestId: id,
            fromStatus: event.from,
            toStatus: event.to,
            eventType: event.type,
            actorType: ctx.db.actorType,
            actorId: ctx.db.actorId,
            note:
              body.action === 'refuse' || body.action === 'reopen' || body.action === 'escalate'
                ? await seal(cipher, tenantId, 'privacy_request_events.note', event.reason)
                : null,
          },
        });
        await emit(
          db,
          ctx.db,
          'privacy_request.status_changed',
          'privacy_request',
          id,
          cur.subjectId,
          {
            case_id: id,
            from_status: event.from,
            to_status: event.to,
          },
        );
        await writeAuditEvent(db, ctx.db, {
          action: `privacy_request.${body.action}`,
          targetType: 'privacy_request',
          targetId: id,
          metadata: {
            requestType: cur.type,
            fromStatus: event.from,
            toStatus: event.to,
            ...(body.action === 'assign' ? { assigneeUserId: body.assignee_user_id } : {}),
          },
        });
        return db.privacyRequest.findFirstOrThrow({ where: { id, tenantId } });
      });
      return { body: summaryBody(row) };
    },
  });

  return [intake, list, detail, patch];
}

/** The assignee must be an ACTIVE member of this workspace (RLS scopes the query to it). */
export async function requireAssignee(db: TenantDb, tenantId: string, userId: string) {
  const m = await db.membership.findFirst({
    where: { tenantId, userId, status: 'ACTIVE' },
    select: { id: true },
  });
  if (!m) throw new HttpError(400, 'invalid_assignee', 'The assignee is not an active member');
}
