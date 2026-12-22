/**
 * M15 Data Principal side: a verified portal session (purpose `privacy_request`) opens rights requests,
 * reads its own requests and the responses staff sent, and manages its nomination (S14, Rule 14).
 *
 * The portal session is the identity proof, so a request starts at VERIFIED with an EMAIL_OTP
 * identity-verification row. Everything personal (details, address, nominee) is AES-256-GCM encrypted;
 * the request is found again by the address HMAC the session carries (`sub`), never by the address.
 */
import { HttpError, defineRoute, notFound, parsePage, toPage } from '@dpdp/auth';
import { withTenant, writeAuditEvent, type TenantDb } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import { z } from 'zod';
import { decBytes, emit, encBytes, rightsDueAt, withReference } from './case-support.js';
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

const LIMITS = { ip: { window: 60, max: 60 }, slug: { window: 60, max: 600 } };
const TYPES = ['ACCESS', 'CORRECTION', 'COMPLETION', 'UPDATING', 'ERASURE', 'NOMINATION'] as const;

const nomineeSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    contact: z.string().trim().min(1).max(254),
    relationship: z.string().trim().min(1).max(100).optional(),
  })
  .strict();

const createBody = z
  .object({
    type: z.enum(TYPES),
    details: z.string().trim().min(1).max(5000).optional(),
    nominee: nomineeSchema.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.type === 'NOMINATION' && !v.nominee) {
      ctx.addIssue({ code: 'custom', path: ['nominee'], message: 'nominee is required' });
    }
    if (v.type !== 'NOMINATION' && v.nominee) {
      ctx.addIssue({
        code: 'custom',
        path: ['nominee'],
        message: 'nominee is only for NOMINATION',
      });
    }
  });

type RequestRow = {
  id: string;
  reference: string;
  type: Schemas['PrivacyRequestType'];
  status: Schemas['PrivacyRequestStatus'];
  receivedAt: Date;
  dueAt: Date | null;
  respondedAt: Date | null;
  closedAt: Date | null;
};

export const portalRequestBody = (r: RequestRow): Schemas['PortalPrivacyRequest'] => ({
  id: r.id,
  reference: r.reference,
  type: r.type,
  status: r.status,
  received_at: iso(r.receivedAt),
  due_at: r.dueAt ? iso(r.dueAt) : null,
  sla_configured: r.dueAt !== null,
  responded_at: r.respondedAt ? iso(r.respondedAt) : null,
  closed_at: r.closedAt ? iso(r.closedAt) : null,
});

/** OUTBOUND correspondence, decrypted for the person it was written to (portal only, never email). */
export async function portalCommunications(
  rt: PrivacyRuntime,
  db: TenantDb,
  tenantId: string,
  where: { privacyRequestId: string } | { grievanceId: string },
): Promise<Schemas['PortalCommunication'][]> {
  const rows = await db.communication.findMany({
    where: { tenantId, direction: 'OUTBOUND', ...where },
    orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
  });
  return Promise.all(
    rows.map(async (m) => ({
      id: m.id,
      subject_line: m.subjectLine,
      body: (await decBytes(rt.cipher(), tenantId, 'communications.body_enc', m.bodyEnc)) ?? '',
      occurred_at: iso(m.occurredAt),
    })),
  );
}

type NominationRow = {
  id: string;
  status: Schemas['PortalNomination']['status'];
  nomineeNameEnc: Uint8Array;
  nomineeContactEnc: Uint8Array;
  relationship: string | null;
  effectiveAt: Date;
  revokedAt: Date | null;
};

async function nominationBody(
  rt: PrivacyRuntime,
  tenantId: string,
  n: NominationRow,
): Promise<Schemas['PortalNomination']> {
  return {
    id: n.id,
    status: n.status,
    nominee_name: (await decBytes(
      rt.cipher(),
      tenantId,
      'nominations.nominee_name_enc',
      n.nomineeNameEnc,
    ))!,
    nominee_contact: (await decBytes(
      rt.cipher(),
      tenantId,
      'nominations.nominee_contact_enc',
      n.nomineeContactEnc,
    ))!,
    relationship: n.relationship,
    effective_at: iso(n.effectiveAt),
    revoked_at: n.revokedAt ? iso(n.revokedAt) : null,
  };
}

export function rightsPortalRoutes(rt: PrivacyRuntime) {
  const create = defineRoute({
    method: 'POST',
    path: '/api/v1/public/privacy-centres/:slug/me/requests',
    auth: 'public',
    body: createBody,
    handler: async ({ ctx, params, body, request }) => {
      const slug = params.slug!;
      await limitPublic(rt, 'me', slug, request, LIMITS);
      const c = await publishedCentre(rt, slug, request, ctx.requestId);
      const claims = portalSession(rt, c, request, { csrf: true });
      requirePurpose(claims, 'privacy_request');
      await limit(rt, `request:${c.tenantId}:${claims.sub}`, { window: 3600, max: 20 });
      const cipher = rt.cipher();

      const created = await withReference('PR', (reference) =>
        withTenant(c.db, async (db) => {
          const { email, verifiedAt } = await verifiedEmail(rt, db, c.tenantId, claims);
          const now = new Date();
          const subjectIds = await subjectIdsOf(db, c.tenantId, claims);
          let subjectId = subjectIds[0] ?? null;

          if (body.type === 'NOMINATION') {
            // A nomination hangs off a subject row, so a person who never gave consent gets one now.
            // It uses the same pseudonymous reference a client backend would send (CLIENT_REF).
            if (!subjectId) {
              const first = claims.refs[0]!;
              subjectId = (
                await db.subject.create({
                  data: { tenantId: c.tenantId, refType: first.t, refHash: first.h },
                  select: { id: true },
                })
              ).id;
              subjectIds.push(subjectId);
            }
            const active = await db.nomination.findFirst({
              where: { tenantId: c.tenantId, subjectId: { in: subjectIds }, status: 'ACTIVE' },
              select: { id: true },
            });
            if (active) {
              throw new HttpError(
                409,
                'active_nomination_exists',
                'You already have an active nominee. Revoke it first.',
              );
            }
          }

          const row = await db.privacyRequest.create({
            data: {
              tenantId: c.tenantId,
              reference,
              type: body.type,
              status: 'VERIFIED',
              channel: 'PRIVACY_CENTRE',
              subjectId,
              requesterEmailEnc: await encBytes(
                cipher,
                c.tenantId,
                'privacy_requests.requester_email_enc',
                email,
              ),
              requesterEmailHash: claims.sub,
              ...(body.details
                ? {
                    detailsEnc: await encBytes(
                      cipher,
                      c.tenantId,
                      'privacy_requests.details_enc',
                      body.details,
                    ),
                  }
                : {}),
              receivedAt: now,
              verifiedAt: now,
              dueAt: await rightsDueAt(db, c.tenantId, now),
            },
          });
          await db.identityVerification.create({
            data: {
              tenantId: c.tenantId,
              requestId: row.id,
              method: 'EMAIL_OTP',
              status: 'VERIFIED',
              verifiedAt,
            },
          });
          await db.privacyRequestEvent.create({
            data: {
              tenantId: c.tenantId,
              requestId: row.id,
              fromStatus: null,
              toStatus: 'VERIFIED',
              eventType: 'CREATED',
              actorType: 'DATA_PRINCIPAL',
            },
          });
          if (body.nominee) {
            await db.nomination.create({
              data: {
                tenantId: c.tenantId,
                subjectId: subjectId!,
                nomineeNameEnc: await encBytes(
                  cipher,
                  c.tenantId,
                  'nominations.nominee_name_enc',
                  body.nominee.name,
                ),
                nomineeContactEnc: await encBytes(
                  cipher,
                  c.tenantId,
                  'nominations.nominee_contact_enc',
                  body.nominee.contact,
                ),
                relationship: body.nominee.relationship ?? null,
                createdViaRequestId: row.id,
              },
            });
          }
          await emit(db, c.db, 'privacy_request.created', 'privacy_request', row.id, subjectId, {
            case_id: row.id,
            case_type: row.type,
            due_at: row.dueAt ? iso(row.dueAt) : null,
          });
          await writeAuditEvent(db, c.db, {
            action: 'privacy_request.created',
            targetType: 'privacy_request',
            targetId: row.id,
            metadata: {
              requestType: row.type,
              channel: 'PRIVACY_CENTRE',
              slaConfigured: row.dueAt !== null,
            },
          });
          return row;
        }),
      );
      return { status: 201, body: portalRequestBody(created) };
    },
  });

  const list = defineRoute({
    method: 'GET',
    path: '/api/v1/public/privacy-centres/:slug/me/requests',
    auth: 'public',
    handler: async ({ ctx, params, query, request }) => {
      const slug = params.slug!;
      await limitPublic(rt, 'me', slug, request, LIMITS);
      const c = await publishedCentre(rt, slug, request, ctx.requestId);
      const claims = portalSession(rt, c, request, { csrf: false });
      requirePurpose(claims, 'privacy_request');
      const page = parsePage(query);
      const rows = await withTenant(c.db, (db) =>
        db.privacyRequest.findMany({
          where: { tenantId: c.tenantId, requesterEmailHash: claims.sub },
          orderBy: { id: 'desc' },
          take: page.limit + 1,
          ...(page.cursor ? { cursor: { id: page.cursor }, skip: 1 } : {}),
        }),
      );
      const out = toPage(rows, page.limit, (r) => r.id);
      const body: Schemas['PortalPrivacyRequestList'] = {
        data: out.data.map(portalRequestBody),
        next_cursor: out.next_cursor,
      };
      return { body };
    },
  });

  const detail = defineRoute({
    method: 'GET',
    path: '/api/v1/public/privacy-centres/:slug/me/requests/:id',
    auth: 'public',
    handler: async ({ ctx, params, request }) => {
      const slug = params.slug!;
      await limitPublic(rt, 'me', slug, request, LIMITS);
      const c = await publishedCentre(rt, slug, request, ctx.requestId);
      const claims = portalSession(rt, c, request, { csrf: false });
      requirePurpose(claims, 'privacy_request');
      const id = requireId(params.id);
      const body = await withTenant(c.db, async (db) => {
        // Another subject's request is indistinguishable from one that does not exist.
        const row = await db.privacyRequest.findFirst({
          where: { id, tenantId: c.tenantId, requesterEmailHash: claims.sub },
        });
        if (!row) throw notFound();
        const out: Schemas['PortalPrivacyRequestDetail'] = {
          ...portalRequestBody(row),
          communications: await portalCommunications(rt, db, c.tenantId, { privacyRequestId: id }),
        };
        return out;
      });
      return { body };
    },
  });

  const nominations = defineRoute({
    method: 'GET',
    path: '/api/v1/public/privacy-centres/:slug/me/nominations',
    auth: 'public',
    handler: async ({ ctx, params, request }) => {
      const slug = params.slug!;
      await limitPublic(rt, 'me', slug, request, LIMITS);
      const c = await publishedCentre(rt, slug, request, ctx.requestId);
      const claims = portalSession(rt, c, request, { csrf: false });
      requirePurpose(claims, 'privacy_request');
      const data = await withTenant(c.db, async (db) => {
        const subjectIds = await subjectIdsOf(db, c.tenantId, claims);
        const rows = await db.nomination.findMany({
          where: { tenantId: c.tenantId, subjectId: { in: subjectIds } },
          orderBy: { id: 'desc' },
          take: 50,
        });
        return Promise.all(rows.map((n) => nominationBody(rt, c.tenantId, n)));
      });
      const body: Schemas['PortalNominationList'] = { data };
      return { body };
    },
  });

  const revoke = defineRoute({
    method: 'POST',
    path: '/api/v1/public/privacy-centres/:slug/me/nominations/:id/revoke',
    auth: 'public',
    handler: async ({ ctx, params, request }) => {
      const slug = params.slug!;
      await limitPublic(rt, 'me', slug, request, LIMITS);
      const c = await publishedCentre(rt, slug, request, ctx.requestId);
      const claims = portalSession(rt, c, request, { csrf: true });
      requirePurpose(claims, 'privacy_request');
      const id = requireId(params.id);
      const body = await withTenant(c.db, async (db) => {
        const subjectIds = await subjectIdsOf(db, c.tenantId, claims);
        const n = await db.nomination.findFirst({
          where: { id, tenantId: c.tenantId, subjectId: { in: subjectIds } },
        });
        if (!n) throw notFound();
        // Only ACTIVE -> REVOKED; a concurrent second revoke matches no row.
        const done = await db.nomination.updateMany({
          where: { id, tenantId: c.tenantId, status: 'ACTIVE' },
          data: { status: 'REVOKED', revokedAt: new Date() },
        });
        if (done.count !== 1) {
          throw new HttpError(409, 'not_active', `The nomination is already ${n.status}`);
        }
        await writeAuditEvent(db, c.db, {
          action: 'nomination.revoked',
          targetType: 'nomination',
          targetId: id,
          metadata: { fromStatus: 'ACTIVE', toStatus: 'REVOKED' },
        });
        const fresh = await db.nomination.findFirstOrThrow({ where: { id, tenantId: c.tenantId } });
        return nominationBody(rt, c.tenantId, fresh);
      });
      return { body };
    },
  });

  return [create, list, detail, nominations, revoke];
}
