/**
 * M16 grievances (S13, Rule 14). The Data Principal opens a grievance in the privacy centre; staff
 * (PRIVACY_OFFICER / CLIENT_ADMIN, `grievances` module) assign, work, resolve, escalate, close and
 * reopen it. `due_at` = received + the tenant's published `grievance_sla_days` (1 to 90).
 * Same guarantees as rights requests: encrypted personal data, one transaction per action with an
 * event row, an audit event (ids and enums) and `grievance.status_changed`.
 */
import { HttpError, defineRoute, notFound, parsePage, toPage } from '@dpdp/auth';
import { normaliseEmail } from '@dpdp/crypto';
import { withTenant, writeAuditEvent, type Prisma } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import { z } from 'zod';
import {
  applyCaseAction,
  GRIEVANCE,
  type CaseInput,
  type GrievanceAction,
} from './case-machine.js';
import {
  addDays,
  authoriseModule,
  decBytes,
  emit,
  encBytes,
  isOverdue,
  recordResponse,
  seal,
  unseal,
  validGrievanceSla,
  withReference,
} from './case-support.js';
import { portalCommunications } from './rights-portal.js';
import { requireAssignee } from './rights-staff.js';
import {
  limit,
  limitPublic,
  portalSession,
  publishedCentre,
  requirePurpose,
  subjectIdsOf,
  verifiedEmail,
  type PrivacyRuntime,
} from './runtime.js';
import { iso, requireId } from './util.js';
import { emailSubjectRefs } from './verify.js';

const MODULE = 'grievances' as const;
const LIMITS = { ip: { window: 60, max: 60 }, slug: { window: 60, max: 600 } };
const STATUSES = [
  'RECEIVED',
  'ASSIGNED',
  'IN_PROGRESS',
  'RESOLVED',
  'ESCALATED',
  'CLOSED',
] as const;
const CATEGORIES = [
  'NOTICE',
  'CONSENT',
  'RIGHTS_REQUEST',
  'DATA_ACCURACY',
  'SECURITY',
  'OTHER',
] as const;
const DONE = ['RESOLVED', 'CLOSED'];

const text = (max: number) => z.string().trim().min(1).max(max);
const createBody = z
  .object({
    category: z.enum(CATEGORIES),
    description: text(5000),
    privacy_request_id: z.uuid().optional(),
  })
  .strict();

const intakeBody = z
  .object({
    channel: z.enum(['EMAIL', 'PHONE', 'POST', 'IN_PERSON']),
    category: z.enum(CATEGORIES),
    description: text(5000),
    complainant_email: z.email().max(254).optional(),
    privacy_request_id: z.uuid().optional(),
  })
  .strict();

const updateBody = z.discriminatedUnion('action', [
  z.object({ action: z.literal('assign'), assignee_user_id: z.uuid() }).strict(),
  z.object({ action: z.literal('start') }).strict(),
  z.object({ action: z.literal('resolve'), summary: text(5000) }).strict(),
  z
    .object({ action: z.literal('escalate'), reason: z.string().trim().max(2000).optional() })
    .strict(),
  z.object({ action: z.literal('close') }).strict(),
  z.object({ action: z.literal('reopen'), reason: text(2000) }).strict(),
]);
type UpdateBody = z.infer<typeof updateBody>;

type Row = {
  id: string;
  reference: string;
  category: string | null;
  status: Schemas['GrievanceStatus'];
  channel: string;
  receivedAt: Date;
  dueAt: Date;
  resolvedAt: Date | null;
  closedAt: Date | null;
  isEscalated: boolean;
  escalatedAt: Date | null;
  assigneeUserId: string | null;
};

const portalBody = (r: Row): Schemas['PortalGrievance'] => ({
  id: r.id,
  reference: r.reference,
  category: r.category,
  status: r.status,
  received_at: iso(r.receivedAt),
  due_at: iso(r.dueAt),
  resolved_at: r.resolvedAt ? iso(r.resolvedAt) : null,
  closed_at: r.closedAt ? iso(r.closedAt) : null,
});

export const grievanceSummary = (r: Row, now = new Date()): Schemas['GrievanceSummary'] => ({
  id: r.id,
  reference: r.reference,
  category: r.category,
  status: r.status,
  channel: r.channel,
  received_at: iso(r.receivedAt),
  due_at: iso(r.dueAt),
  is_overdue: isOverdue(r.dueAt, r.status, DONE, now),
  is_escalated: r.isEscalated,
  escalated_at: r.escalatedAt ? iso(r.escalatedAt) : null,
  assignee_user_id: r.assigneeUserId,
});

function toInput(body: UpdateBody): CaseInput<GrievanceAction> {
  switch (body.action) {
    case 'assign':
      return { action: 'assign', assigneeUserId: body.assignee_user_id };
    case 'reopen':
      return { action: 'reopen', reason: body.reason };
    case 'escalate':
      return { action: 'escalate', reason: body.reason ?? null };
    default:
      return { action: body.action };
  }
}

export function grievancePortalRoutes(rt: PrivacyRuntime) {
  const create = defineRoute({
    method: 'POST',
    path: '/api/v1/public/privacy-centres/:slug/me/grievances',
    auth: 'public',
    body: createBody,
    handler: async ({ ctx, params, body, request }) => {
      const slug = params.slug!;
      await limitPublic(rt, 'me', slug, request, LIMITS);
      const c = await publishedCentre(rt, slug, request, ctx.requestId);
      const claims = portalSession(rt, c, request, { csrf: true });
      requirePurpose(claims, 'grievance');
      await limit(rt, `grievance:${c.tenantId}:${claims.sub}`, { window: 3600, max: 20 });
      const cipher = rt.cipher();

      const created = await withReference('GR', (reference) =>
        withTenant(c.db, async (db) => {
          const profile = await db.tenantProfile.findUnique({
            where: { tenantId: c.tenantId },
            select: { grievanceSlaDays: true },
          });
          const days = profile?.grievanceSlaDays;
          if (!validGrievanceSla(days)) {
            throw new HttpError(
              409,
              'sla_invalid',
              'The grievance response period of this organisation is not configured correctly',
            );
          }
          if (body.privacy_request_id) {
            // Only the subject's own requests can be linked; anyone else's looks the same as no request.
            const own = await db.privacyRequest.findFirst({
              where: {
                id: body.privacy_request_id,
                tenantId: c.tenantId,
                requesterEmailHash: claims.sub,
              },
              select: { id: true },
            });
            if (!own)
              throw new HttpError(
                400,
                'invalid_privacy_request',
                'privacy_request_id is not one of your requests',
              );
          }
          const { email } = await verifiedEmail(rt, db, c.tenantId, claims);
          const subjectId = (await subjectIdsOf(db, c.tenantId, claims))[0] ?? null;
          const now = new Date();
          const row = await db.grievance.create({
            data: {
              tenantId: c.tenantId,
              reference,
              status: 'RECEIVED',
              channel: 'PRIVACY_CENTRE',
              category: body.category,
              subjectId,
              complainantEmailEnc: await encBytes(
                cipher,
                c.tenantId,
                'grievances.complainant_email_enc',
                email,
              ),
              complainantEmailHash: claims.sub,
              descriptionEnc: await encBytes(
                cipher,
                c.tenantId,
                'grievances.description_enc',
                body.description,
              ),
              privacyRequestId: body.privacy_request_id ?? null,
              receivedAt: now,
              dueAt: addDays(now, days),
            },
          });
          await db.grievanceEvent.create({
            data: {
              tenantId: c.tenantId,
              grievanceId: row.id,
              fromStatus: null,
              toStatus: 'RECEIVED',
              eventType: 'CREATED',
              actorType: 'DATA_PRINCIPAL',
            },
          });
          await emit(db, c.db, 'grievance.created', 'grievance', row.id, subjectId, {
            case_id: row.id,
            case_type: 'GRIEVANCE',
            due_at: iso(row.dueAt),
          });
          await writeAuditEvent(db, c.db, {
            action: 'grievance.created',
            targetType: 'grievance',
            targetId: row.id,
            metadata: {
              category: body.category,
              slaDays: days,
              linkedRequest: row.privacyRequestId !== null,
            },
          });
          return row;
        }),
      );
      return { status: 201, body: portalBody(created) };
    },
  });

  const list = defineRoute({
    method: 'GET',
    path: '/api/v1/public/privacy-centres/:slug/me/grievances',
    auth: 'public',
    handler: async ({ ctx, params, query, request }) => {
      const slug = params.slug!;
      await limitPublic(rt, 'me', slug, request, LIMITS);
      const c = await publishedCentre(rt, slug, request, ctx.requestId);
      const claims = portalSession(rt, c, request, { csrf: false });
      requirePurpose(claims, 'grievance');
      const page = parsePage(query);
      const rows = await withTenant(c.db, (db) =>
        db.grievance.findMany({
          where: { tenantId: c.tenantId, complainantEmailHash: claims.sub },
          orderBy: { id: 'desc' },
          take: page.limit + 1,
          ...(page.cursor ? { cursor: { id: page.cursor }, skip: 1 } : {}),
        }),
      );
      const out = toPage(rows, page.limit, (r) => r.id);
      const body: Schemas['PortalGrievanceList'] = {
        data: out.data.map(portalBody),
        next_cursor: out.next_cursor,
      };
      return { body };
    },
  });

  const detail = defineRoute({
    method: 'GET',
    path: '/api/v1/public/privacy-centres/:slug/me/grievances/:id',
    auth: 'public',
    handler: async ({ ctx, params, request }) => {
      const slug = params.slug!;
      await limitPublic(rt, 'me', slug, request, LIMITS);
      const c = await publishedCentre(rt, slug, request, ctx.requestId);
      const claims = portalSession(rt, c, request, { csrf: false });
      requirePurpose(claims, 'grievance');
      const id = requireId(params.id);
      const body = await withTenant(c.db, async (db) => {
        const row = await db.grievance.findFirst({
          where: { id, tenantId: c.tenantId, complainantEmailHash: claims.sub },
        });
        if (!row) throw notFound();
        const out: Schemas['PortalGrievanceDetail'] = {
          ...portalBody(row),
          communications: await portalCommunications(rt, db, c.tenantId, { grievanceId: id }),
        };
        return out;
      });
      return { body };
    },
  });

  return [create, list, detail];
}

export function grievanceStaffRoutes(rt: PrivacyRuntime) {
  const intake = defineRoute({
    method: 'POST',
    path: '/api/v1/grievances',
    auth: 'tenant',
    permission: { action: 'create', module: MODULE },
    body: intakeBody,
    handler: async ({ ctx, body }) => {
      const cipher = rt.cipher();
      const tenantId = ctx.tenantId;
      const email = body.complainant_email ? normaliseEmail(body.complainant_email) : null;
      const row = await withReference('GR', (reference) =>
        withTenant(ctx.db, async (db) => {
          const profile = await db.tenantProfile.findUnique({
            where: { tenantId },
            select: { grievanceSlaDays: true },
          });
          const days = profile?.grievanceSlaDays;
          if (!validGrievanceSla(days)) {
            throw new HttpError(
              409,
              'sla_invalid',
              'The grievance response period of this organisation is not configured correctly',
            );
          }
          if (body.privacy_request_id) {
            const own = await db.privacyRequest.findFirst({
              where: { id: body.privacy_request_id, tenantId },
              select: { id: true },
            });
            if (!own)
              throw new HttpError(
                400,
                'invalid_privacy_request',
                'privacy_request_id is not a request of this workspace',
              );
          }
          const refs = email ? emailSubjectRefs(rt.hasher, email) : null;
          const subject = refs
            ? await db.subject.findFirst({
                where: { tenantId, OR: refs.refs.map((r) => ({ refType: r.t, refHash: r.h })) },
                select: { id: true },
              })
            : null;
          const now = new Date();
          const created = await db.grievance.create({
            data: {
              tenantId,
              reference,
              status: 'RECEIVED',
              channel: body.channel,
              category: body.category,
              subjectId: subject?.id ?? null,
              ...(email
                ? {
                    complainantEmailEnc: await encBytes(
                      cipher,
                      tenantId,
                      'grievances.complainant_email_enc',
                      email,
                    ),
                    complainantEmailHash: refs!.sub,
                  }
                : {}),
              descriptionEnc: await encBytes(
                cipher,
                tenantId,
                'grievances.description_enc',
                body.description,
              ),
              privacyRequestId: body.privacy_request_id ?? null,
              receivedAt: now,
              dueAt: addDays(now, days),
            },
          });
          await db.grievanceEvent.create({
            data: {
              tenantId,
              grievanceId: created.id,
              fromStatus: null,
              toStatus: 'RECEIVED',
              eventType: 'CREATED',
              actorType: ctx.db.actorType,
              actorId: ctx.db.actorId,
            },
          });
          await emit(
            db,
            ctx.db,
            'grievance.created',
            'grievance',
            created.id,
            subject?.id ?? null,
            {
              case_id: created.id,
              case_type: 'GRIEVANCE',
              due_at: iso(created.dueAt),
            },
          );
          await writeAuditEvent(db, ctx.db, {
            action: 'grievance.created',
            targetType: 'grievance',
            targetId: created.id,
            metadata: {
              category: body.category,
              channel: body.channel,
              slaDays: days,
              linkedRequest: created.privacyRequestId !== null,
            },
          });
          return created;
        }),
      );
      return { status: 201, body: grievanceSummary(row) };
    },
  });

  const list = defineRoute({
    method: 'GET',
    path: '/api/v1/grievances',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, query }) => {
      const page = parsePage(query);
      const statusRaw = query.get('status');
      const status = statusRaw === null ? undefined : z.enum(STATUSES).safeParse(statusRaw).data;
      if (statusRaw !== null && !status)
        throw new HttpError(400, 'invalid_query', 'status is invalid');
      const assignee = query.get('assignee');
      if (assignee !== null && !z.uuid().safeParse(assignee).success) {
        throw new HttpError(400, 'invalid_query', 'assignee is invalid');
      }
      const overdue = query.get('overdue');
      if (overdue !== null && overdue !== 'true' && overdue !== 'false') {
        throw new HttpError(400, 'invalid_query', 'overdue must be true or false');
      }
      const now = new Date();
      const and: Prisma.GrievanceWhereInput[] = [];
      if (status) and.push({ status });
      if (overdue === 'true')
        and.push({ dueAt: { lt: now } }, { status: { notIn: ['RESOLVED', 'CLOSED'] } });
      if (overdue === 'false')
        and.push({ OR: [{ dueAt: { gte: now } }, { status: { in: ['RESOLVED', 'CLOSED'] } }] });
      const rows = await withTenant(ctx.db, (db) =>
        db.grievance.findMany({
          where: {
            tenantId: ctx.tenantId,
            ...(assignee ? { assigneeUserId: assignee } : {}),
            AND: and,
          },
          orderBy: { id: 'desc' },
          take: page.limit + 1,
          ...(page.cursor ? { cursor: { id: page.cursor }, skip: 1 } : {}),
        }),
      );
      const out = toPage(rows, page.limit, (r) => r.id);
      const body: Schemas['GrievanceList'] = {
        data: out.data.map((r) => grievanceSummary(r, now)),
        next_cursor: out.next_cursor,
      };
      return { body };
    },
  });

  const detail = defineRoute({
    method: 'GET',
    path: '/api/v1/grievances/:id',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, params }) => {
      const id = requireId(params.id);
      const cipher = rt.cipher();
      const tenantId = ctx.tenantId;
      const body = await withTenant(ctx.db, async (db) => {
        const g = await db.grievance.findFirst({
          where: { id, tenantId },
          include: {
            events: { orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] },
            communications: { orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] },
          },
        });
        if (!g) throw notFound();
        const out: Schemas['GrievanceDetail'] = {
          ...grievanceSummary(g),
          description: await decBytes(
            cipher,
            tenantId,
            'grievances.description_enc',
            g.descriptionEnc,
          ),
          complainant_email: await decBytes(
            cipher,
            tenantId,
            'grievances.complainant_email_enc',
            g.complainantEmailEnc,
          ),
          privacy_request_id: g.privacyRequestId,
          resolved_at: g.resolvedAt ? iso(g.resolvedAt) : null,
          closed_at: g.closedAt ? iso(g.closedAt) : null,
          events: await Promise.all(
            g.events.map(async (e) => ({
              id: e.id,
              event_type: e.eventType,
              from_status: e.fromStatus,
              to_status: e.toStatus,
              actor_type: e.actorType,
              actor_id: e.actorId,
              note: await unseal(cipher, tenantId, 'grievance_events.note', e.note),
              occurred_at: iso(e.occurredAt),
            })),
          ),
          communications: await Promise.all(
            g.communications.map(async (m) => ({
              id: m.id,
              direction: m.direction,
              subject_line: m.subjectLine,
              body: await decBytes(cipher, tenantId, 'communications.body_enc', m.bodyEnc),
              occurred_at: iso(m.occurredAt),
            })),
          ),
        };
        await writeAuditEvent(db, ctx.db, {
          action: 'grievance.read_decrypted',
          targetType: 'grievance',
          targetId: id,
          metadata: { communicationCount: g.communications.length, eventCount: g.events.length },
        });
        return out;
      });
      return { body };
    },
  });

  const patch = defineRoute({
    method: 'PATCH',
    path: '/api/v1/grievances/:id',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    body: updateBody,
    handler: async ({ ctx, params, body }) => {
      const id = requireId(params.id);
      authoriseModule(ctx, 'update', MODULE);
      const cipher = rt.cipher();
      const tenantId = ctx.tenantId;
      const row = await withTenant(ctx.db, async (db) => {
        const cur = await db.grievance.findFirst({ where: { id, tenantId } });
        if (!cur) throw notFound();
        const result = applyCaseAction(
          GRIEVANCE,
          {
            status: cur.status as Exclude<typeof cur.status, 'ESCALATED'>,
            assigneeUserId: cur.assigneeUserId,
            reopenCount: 0,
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
        const data: Prisma.GrievanceUncheckedUpdateManyInput = {
          status: next.status,
          assigneeUserId: next.assigneeUserId,
          isEscalated: next.isEscalated,
        };
        switch (body.action) {
          case 'resolve':
            data.resolvedAt = now;
            data.resolutionSummary = await seal(
              cipher,
              tenantId,
              'grievances.resolution_summary',
              body.summary,
            );
            await recordResponse(db, ctx.db, cipher, {
              kind: 'grievance',
              caseId: id,
              reference: cur.reference,
              message: body.summary,
              email: {
                enc: cur.complainantEmailEnc,
                hash: cur.complainantEmailHash,
                column: 'grievances.complainant_email_enc',
              },
            });
            break;
          case 'close':
            data.closedAt = now;
            break;
          case 'reopen':
            data.closedAt = null;
            data.resolvedAt = null;
            break;
          case 'escalate':
            data.escalatedAt = now;
            break;
          default:
            break;
        }
        const done = await db.grievance.updateMany({
          where: { id, tenantId, updatedAt: cur.updatedAt },
          data,
        });
        if (done.count !== 1) {
          throw new HttpError(
            409,
            'concurrent_update',
            'The grievance changed. Reload and try again.',
          );
        }
        await db.grievanceEvent.create({
          data: {
            tenantId,
            grievanceId: id,
            fromStatus: event.from,
            toStatus: event.to,
            eventType: event.type,
            actorType: ctx.db.actorType,
            actorId: ctx.db.actorId,
            note:
              body.action === 'reopen' || body.action === 'escalate'
                ? await seal(cipher, tenantId, 'grievance_events.note', event.reason)
                : null,
          },
        });
        await emit(db, ctx.db, 'grievance.status_changed', 'grievance', id, cur.subjectId, {
          case_id: id,
          from_status: event.from,
          to_status: event.to,
        });
        await writeAuditEvent(db, ctx.db, {
          action: `grievance.${body.action}`,
          targetType: 'grievance',
          targetId: id,
          metadata: {
            fromStatus: event.from,
            toStatus: event.to,
            ...(body.action === 'assign' ? { assigneeUserId: body.assignee_user_id } : {}),
          },
        });
        return db.grievance.findFirstOrThrow({ where: { id, tenantId } });
      });
      return { body: grievanceSummary(row) };
    },
  });

  return [intake, list, detail, patch];
}
