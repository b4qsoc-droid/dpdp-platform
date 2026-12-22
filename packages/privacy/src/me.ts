/**
 * M14 self-service for a verified Data Principal: current consent decisions and withdrawal.
 * The ledger rules are the same as M10's POST /consent/withdraw (append-only WITHDRAWN event, receipt,
 * consent.withdrawn outbox row, 409 unless the current decision is GRANTED), written here against the
 * database layer because this package must not import @dpdp/consent.
 */
import { randomBytes } from 'node:crypto';
import { HttpError, defineRoute, forbidden } from '@dpdp/auth';
import { sha256Hex } from '@dpdp/crypto';
import { withTenant } from '@dpdp/database';
import { EVENT_VERSIONS, type Schemas } from '@dpdp/shared-types';
import { limitPublic, portalSession, publishedCentre, type PrivacyRuntime } from './runtime.js';
import { canonicalJson, conflictOnUnique, iso, requireId } from './util.js';
import type { PortalClaims } from './session.js';

const LIMITS = { ip: { window: 60, max: 60 }, slug: { window: 60, max: 600 } };

function requireConsentSession(claims: PortalClaims) {
  if (claims.purpose !== 'manage_consent') {
    throw forbidden('wrong_purpose', 'This session was not verified to manage consent');
  }
}

export function meRoutes(rt: PrivacyRuntime) {
  const list = defineRoute({
    method: 'GET',
    path: '/api/v1/public/privacy-centres/:slug/me/consents',
    auth: 'public',
    handler: async ({ ctx, params, request }) => {
      const slug = params.slug!;
      await limitPublic(rt, 'me', slug, request, LIMITS);
      const c = await publishedCentre(rt, slug, request, ctx.requestId);
      const claims = portalSession(rt, c, request, { csrf: false });
      requireConsentSession(claims);
      const states = await withTenant(c.db, async (db) => {
        const subjects = await db.subject.findMany({
          where: {
            tenantId: c.tenantId,
            OR: claims.refs.map((r) => ({ refType: r.t, refHash: r.h })),
          },
          select: { id: true },
        });
        return db.consentState.findMany({
          where: { tenantId: c.tenantId, subjectId: { in: subjects.map((s) => s.id) } },
          orderBy: [{ decidedAt: 'desc' }, { id: 'desc' }],
          include: {
            purpose: { select: { key: true } },
            lastEvent: { select: { purposeVersion: { select: { name: true, version: true } } } },
          },
        });
      });
      const body: Schemas['PortalConsentList'] = {
        data: states.map((s) => ({
          purpose_id: s.purposeId,
          purpose_key: s.purpose.key,
          purpose_name: s.lastEvent.purposeVersion.name,
          purpose_version: s.lastEvent.purposeVersion.version,
          decision: s.decision,
          decided_at: iso(s.decidedAt),
        })),
      };
      return { body };
    },
  });

  const withdraw = defineRoute({
    method: 'POST',
    path: '/api/v1/public/privacy-centres/:slug/me/consents/:purposeId/withdraw',
    auth: 'public',
    handler: async ({ ctx, params, request }) => {
      const slug = params.slug!;
      await limitPublic(rt, 'me', slug, request, LIMITS);
      const c = await publishedCentre(rt, slug, request, ctx.requestId);
      const claims = portalSession(rt, c, request, { csrf: true });
      requireConsentSession(claims);
      const purposeId = requireId(params.purposeId);

      const receipt = await conflictOnUnique(
        'no_active_consent',
        'There is no granted consent to withdraw',
        () =>
          withTenant(c.db, async (db) => {
            const noConsent = new HttpError(
              409,
              'no_active_consent',
              'There is no granted consent to withdraw',
            );
            const subjects = await db.subject.findMany({
              where: {
                tenantId: c.tenantId,
                OR: claims.refs.map((r) => ({ refType: r.t, refHash: r.h })),
              },
              select: { id: true },
            });
            const state = await db.consentState.findFirst({
              where: {
                tenantId: c.tenantId,
                purposeId,
                subjectId: { in: subjects.map((s) => s.id) },
                decision: 'GRANTED',
              },
              include: {
                purpose: { select: { key: true } },
                lastEvent: {
                  select: {
                    id: true,
                    purposeVersionId: true,
                    noticeVersionId: true,
                    applicationId: true,
                    purposeVersion: { select: { version: true } },
                  },
                },
              },
            });
            if (!state) {
              // Unknown purpose or never granted: same answer, nothing about other subjects.
              const known = await db.purpose.findFirst({
                where: { id: purposeId, tenantId: c.tenantId },
                select: { id: true },
              });
              throw known ? noConsent : new HttpError(404, 'not_found', 'Not found');
            }
            const last = state.lastEvent;
            const now = new Date();
            const summary = [
              {
                purpose_key: state.purpose.key,
                purpose_version: last.purposeVersion.version,
                decision: 'WITHDRAWN',
              },
            ];
            const receiptNumber = `CR-${now.toISOString().slice(0, 10).replaceAll('-', '')}-${randomBytes(6).toString('hex').toUpperCase()}`;
            const receiptHash = sha256Hex(
              canonicalJson({
                receipt_number: receiptNumber,
                subject_id: state.subjectId,
                application_id: last.applicationId,
                notice_version_id: last.noticeVersionId,
                source: 'PRIVACY_CENTRE',
                issued_at: iso(now),
                summary,
              }),
            );
            const r = await db.consentReceipt.create({
              data: {
                tenantId: c.tenantId,
                receiptNumber,
                subjectId: state.subjectId,
                applicationId: last.applicationId,
                noticeVersionId: last.noticeVersionId,
                source: 'PRIVACY_CENTRE',
                summary,
                receiptHash,
                issuedAt: now,
              },
            });
            const event = await db.consentEvent.create({
              data: {
                tenantId: c.tenantId,
                subjectId: state.subjectId,
                purposeId,
                purposeVersionId: last.purposeVersionId,
                noticeVersionId: last.noticeVersionId,
                applicationId: last.applicationId,
                receiptId: r.id,
                decision: 'WITHDRAWN',
                source: 'PRIVACY_CENTRE',
                actorType: 'DATA_PRINCIPAL',
                actorId: null,
                occurredAt: now,
                // One withdrawal per granting event: a concurrent second request hits the unique key.
                idempotencyKey: rt.hasher.hash('portal-withdraw', last.id),
                ipHash: c.db.ipHash,
                userAgentHash: c.db.userAgentHash,
              },
              select: { id: true, recordedAt: true },
            });
            await db.outboxEvent.create({
              data: {
                tenantId: c.tenantId,
                eventType: 'consent.withdrawn',
                aggregateType: 'consent_event',
                aggregateId: event.id,
                occurredAt: event.recordedAt,
                payload: {
                  version: EVENT_VERSIONS['consent.withdrawn'],
                  actor: { type: 'DATA_PRINCIPAL', id: null },
                  subject_ref: state.subjectId,
                  data: {
                    consent_event_id: event.id,
                    purpose_id: purposeId,
                    purpose_version_id: last.purposeVersionId,
                    notice_version_id: last.noticeVersionId,
                    application_id: last.applicationId,
                  },
                },
              },
            });
            return r;
          }),
      );
      const body: Schemas['ConsentReceipt'] = {
        receipt_id: receipt.id,
        subject_id: receipt.subjectId,
        notice_version_id: receipt.noticeVersionId,
        recorded_at: iso(receipt.issuedAt),
        decisions: receipt.summary as Schemas['ConsentDecisionEcho'][],
      };
      return { status: 201, body };
    },
  });

  return [list, withdraw];
}
