/**
 * M10 consent capture: GET /sdk/config, POST /consent/events, POST /consent/withdraw.
 * Append-only: consent_events rows are inserted only; seq/prev_hash/hash/recorded_at and the
 * consent_states row come from database triggers, in the same transaction.
 */
import { randomBytes } from 'node:crypto';
import { HttpError, defineRoute, forbidden, notFound, unauthenticated } from '@dpdp/auth';
import { sha256Hex } from '@dpdp/crypto';
import { withTenant, type TenantDb } from '@dpdp/database';
import { noticeLocalesForDataPrincipal, normalizeLocale } from '@dpdp/i18n';
import { EVENT_VERSIONS, type Schemas } from '@dpdp/shared-types';
import { z } from 'zod';
import { consentIdempotencyHash } from './idempotency.js';
import { tenantLocaleSettings } from './locales.js';
import {
  consumeSubjectTokenJti,
  verifySubjectToken,
  type SubjectTokenClaims,
} from './subject-token.js';
import { canWithdrawConsent } from './withdraw-auth.js';
import {
  assertRefNotReserved,
  applicationOf,
  claimNonce,
  defineKeyRoute,
  fingerprint,
  isAnonymousRef,
  rateLimit,
  requireIdempotencyKey,
  retryOnRace,
  subjectRefHash,
  upsertSubject,
  type ConsentRuntime,
  type KeyContext,
} from './keyed.js';
import {
  SDK_TOKEN_TTL_SECONDS,
  signSdkToken,
  verifySdkToken,
  type SdkTokenClaims,
} from './sdk-token.js';
import { canonicalJson, iso } from './util.js';

type Tx = TenantDb;
type Decision = 'GRANTED' | 'DECLINED' | 'WITHDRAWN';

const CONFIG_LIMIT = { window: 60, max: 120 };
const WRITE_LIMIT = { window: 60, max: 60 };
/** Channel clocks may run a little fast; a decision further in the future is refused. */
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

const eventBody = z
  .object({
    subject_ref: z.string().min(1).max(256),
    notice_version_id: z.uuid(),
    occurred_at: z.iso.datetime({ offset: true }),
    sdk_token: z.string().max(2048).optional(),
    nonce: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
    decisions: z
      .array(
        z
          .object({
            purpose_version_id: z.uuid(),
            decision: z.enum(['GRANTED', 'DECLINED']),
          })
          .strict(),
      )
      .min(1)
      .max(50),
  })
  .strict();

const withdrawBody = z
  .object({
    purpose_id: z.uuid(),
    sdk_token: z.string().max(2048).optional(),
    subject_ref: z.string().min(1).max(256).optional(),
  })
  .strict();

const LOCALE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/;

/** Receipt as returned to the caller. `summary` is stored as JSON and holds no personal data. */
function receiptBody(r: {
  id: string;
  subjectId: string;
  noticeVersionId: string | null;
  issuedAt: Date;
  summary: unknown;
}): Schemas['ConsentReceipt'] {
  return {
    receipt_id: r.id,
    subject_id: r.subjectId,
    notice_version_id: r.noticeVersionId,
    recorded_at: iso(r.issuedAt),
    decisions: r.summary as Schemas['ConsentDecisionEcho'][],
  };
}

const newReceiptNumber = (now: Date) =>
  `CR-${now.toISOString().slice(0, 10).replaceAll('-', '')}-${randomBytes(6).toString('hex').toUpperCase()}`;

/** Site key calls must carry a valid token for this very application, tenant and origin. */
function checkSiteToken(
  hasher: ConsentRuntime['hasher'],
  ctx: Extract<KeyContext, { kind: 'site_key' }>,
  token: string | undefined,
): SdkTokenClaims {
  const claims = token ? verifySdkToken(hasher, token) : null;
  if (!claims) throw unauthenticated('A valid, unexpired sdk_token is required');
  if (
    claims.application_id !== ctx.applicationId ||
    claims.tenant_id !== ctx.tenantId ||
    claims.origin !== ctx.origin
  ) {
    throw forbidden('sdk_token_mismatch', 'The sdk_token was issued for another site or origin');
  }
  return claims;
}

/**
 * Declining or withdrawing something already GRANTED needs proof of WHO the subject is (B5):
 *  - an anonymous ref (the SDK's own random id): an sdk_token bound to that same subject (X-Subject-Ref);
 *  - any other ref: a valid X-Subject-Token signed by the client's backend, consumed here (single use).
 */
async function requireSubjectProof(
  rt: ConsentRuntime,
  ctx: Extract<KeyContext, { kind: 'site_key' }>,
  s: {
    ref: string;
    refHash: string;
    sdk: SdkTokenClaims | null;
    proof: SubjectTokenClaims | null;
  },
): Promise<void> {
  if (isAnonymousRef(s.ref)) {
    if (!s.sdk?.sub || s.sdk.sub !== s.refHash) {
      throw forbidden('subject_mismatch', 'The sdk_token is not bound to this subject');
    }
    return;
  }
  if (!s.proof) {
    throw new HttpError(401, 'subject_token_required', 'X-Subject-Token is required');
  }
  await consumeSubjectTokenJti(rt.redis, ctx.tenantId, s.proof);
}

type OutboxType = 'consent.granted' | 'consent.declined' | 'consent.withdrawn';
const OUTBOX_TYPE: Record<Decision, OutboxType> = {
  GRANTED: 'consent.granted',
  DECLINED: 'consent.declined',
  WITHDRAWN: 'consent.withdrawn',
};

/** Writes one ledger event plus its outbox row. Identifiers and enums only (docs/events.md). */
async function appendEvent(
  db: Tx,
  ctx: KeyContext,
  e: {
    subjectId: string;
    purposeId: string;
    purposeVersionId: string;
    noticeVersionId: string | null;
    applicationId: string;
    receiptId: string;
    decision: Decision;
    occurredAt: Date;
    idempotencyKey: string;
  },
) {
  const event = await db.consentEvent.create({
    data: {
      tenantId: ctx.tenantId,
      subjectId: e.subjectId,
      purposeId: e.purposeId,
      purposeVersionId: e.purposeVersionId,
      noticeVersionId: e.noticeVersionId,
      applicationId: e.applicationId,
      receiptId: e.receiptId,
      decision: e.decision,
      source: ctx.kind === 'site_key' ? 'WEB_SDK' : 'SERVER_API',
      actorType: ctx.db.actorType,
      actorId: ctx.db.actorId,
      occurredAt: e.occurredAt,
      idempotencyKey: e.idempotencyKey,
      ipHash: ctx.db.ipHash,
      userAgentHash: ctx.db.userAgentHash,
    },
    select: { id: true, recordedAt: true },
  });
  const type = OUTBOX_TYPE[e.decision];
  await db.outboxEvent.create({
    data: {
      tenantId: ctx.tenantId,
      eventType: type,
      aggregateType: 'consent_event',
      aggregateId: event.id,
      occurredAt: event.recordedAt,
      payload: {
        version: EVENT_VERSIONS[type],
        actor: { type: ctx.db.actorType, id: ctx.db.actorId },
        subject_ref: e.subjectId,
        data: {
          consent_event_id: event.id,
          purpose_id: e.purposeId,
          purpose_version_id: e.purposeVersionId,
          notice_version_id: e.noticeVersionId,
          application_id: e.applicationId,
        },
      },
    },
  });
  return event;
}

async function issueReceipt(
  db: Tx,
  ctx: KeyContext,
  r: {
    subjectId: string;
    applicationId: string;
    noticeVersionId: string | null;
    summary: Schemas['ConsentDecisionEcho'][];
  },
) {
  const issuedAt = new Date();
  const receiptNumber = newReceiptNumber(issuedAt);
  const source = ctx.kind === 'site_key' ? 'WEB_SDK' : 'SERVER_API';
  const receiptHash = sha256Hex(
    canonicalJson({
      receipt_number: receiptNumber,
      subject_id: r.subjectId,
      application_id: r.applicationId,
      notice_version_id: r.noticeVersionId,
      source,
      issued_at: iso(issuedAt),
      summary: r.summary,
    }),
  );
  return db.consentReceipt.create({
    data: {
      tenantId: ctx.tenantId,
      receiptNumber,
      subjectId: r.subjectId,
      applicationId: r.applicationId,
      noticeVersionId: r.noticeVersionId,
      source,
      summary: r.summary,
      receiptHash,
      issuedAt,
    },
  });
}

export function captureRoutes(rt: ConsentRuntime) {
  const { hasher, redis } = rt;

  // ---------------------------------------------------------------- GET /sdk/config
  const sdkConfig = defineRoute({
    method: 'GET',
    path: '/api/v1/sdk/config',
    auth: 'site_key',
    permission: { action: 'read', module: 'notices' },
    handler: async ({ ctx, query, request }) => {
      await rateLimit(rt, ctx, 'config', CONFIG_LIMIT);
      const locale = query.get('locale');
      if (locale !== null && !LOCALE.test(locale)) {
        throw new HttpError(400, 'invalid_query', 'locale is invalid');
      }
      const subjectRef = request.headers.get('x-subject-ref');
      if (subjectRef !== null && (subjectRef.length < 1 || subjectRef.length > 256)) {
        throw new HttpError(400, 'invalid_header', 'X-Subject-Ref must be 1-256 characters');
      }

      const config = await withTenant(ctx.db, async (db) => {
        // The application's most recently published WEB notice, in the requested locale if there is one.
        const published = await db.noticeVersion.findMany({
          where: {
            tenantId: ctx.tenantId,
            status: 'PUBLISHED',
            notice: { applicationId: ctx.applicationId, channel: 'WEB', isLegacyNotice: false },
          },
          orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
          include: {
            purposes: {
              orderBy: [{ displayOrder: 'asc' }, { id: 'asc' }],
              include: { purposeVersion: { include: { purpose: true } } },
            },
          },
        });
        const latest = published[0];
        if (!latest) return null;
        const ofNotice = published.filter((v) => v.noticeId === latest.noticeId);
        // M35: ?locale= (the SDK's data-locale), else Accept-Language, else the workspace default.
        const chosen = noticeLocalesForDataPrincipal(
          await tenantLocaleSettings(db, ctx.tenantId),
          ofNotice.map((v) => v.locale),
          { requested: locale, acceptLanguage: request.headers.get('accept-language') },
        );
        const version = ofNotice.find((v) => normalizeLocale(v.locale) === chosen);
        if (!version) return null;
        // Essential categories first, then display order. Only ACTIVE trackers of the types the SDK enforces.
        const categories = await db.cookieCategory.findMany({
          where: { tenantId: ctx.tenantId, applicationId: ctx.applicationId },
          orderBy: [{ isEssential: 'desc' }, { displayOrder: 'asc' }, { id: 'asc' }],
          include: {
            trackers: {
              where: { isActive: true, type: { in: ['COOKIE', 'SCRIPT'] } },
              orderBy: { id: 'asc' },
            },
          },
        });
        const centre = await db.privacyCentre.findFirst({
          where: { tenantId: ctx.tenantId, isPublished: true },
          select: { slug: true },
        });
        return { version, categories, centreSlug: centre?.slug ?? null };
      });
      if (!config) throw new HttpError(404, 'no_published_notice', 'No notice is published');
      const { version, categories, centreSlug } = config;

      const { token, expiresAt } = signSdkToken(hasher, {
        application_id: ctx.applicationId,
        tenant_id: ctx.tenantId,
        origin: ctx.origin,
        notice_version_id: version.id,
        sub: subjectRef ? subjectRefHash(hasher, subjectRef) : null,
      });
      const body: Schemas['SdkConfig'] = {
        application_id: ctx.applicationId,
        notice_version_id: version.id,
        title: version.title,
        locale: version.locale,
        sdk_token: token,
        sdk_token_expires_at: iso(expiresAt),
        // The standalone notice page is served by the published privacy centre (M14), if any.
        notice_url:
          centreSlug && rt.publicBaseUrl
            ? `${rt.publicBaseUrl.replace(/\/+$/, '')}/p/${centreSlug}/notices/${version.id}`
            : null,
        cookie_categories: categories.map((c) => ({
          key: c.key,
          name: c.name,
          description: c.description,
          essential: c.isEssential,
          purpose_id: c.purposeId,
          trackers: c.trackers.map((t) => ({ type: t.type, pattern: t.pattern })),
        })),
        purposes: version.purposes
          .filter(
            (p) =>
              p.purposeVersion.status === 'APPROVED' &&
              p.purposeVersion.purpose.status === 'ACTIVE',
          )
          .map((p) => ({
            purpose_id: p.purposeVersion.purposeId,
            purpose_key: p.purposeVersion.purpose.key,
            purpose_version_id: p.purposeVersionId,
            title: p.purposeVersion.name,
            description: p.purposeVersion.description,
            required: !p.isOptional,
          })),
      };
      return {
        body,
        headers: {
          'cache-control': 'private, max-age=60',
          vary: 'Origin, X-Site-Key, X-Subject-Ref, Accept-Language',
        },
      };
    },
  });

  // ---------------------------------------------------------------- POST /consent/events
  const events = defineKeyRoute({
    method: 'POST',
    path: '/api/v1/consent/events',
    permission: { action: 'create', module: 'consent' },
    body: eventBody,
    handler: async ({ ctx, body, request }) => {
      const idemKey = requireIdempotencyKey(request);
      const applicationId = applicationOf(ctx);
      let token: SdkTokenClaims | null = null;
      if (ctx.kind === 'site_key') {
        token = checkSiteToken(hasher, ctx, body.sdk_token);
        if (token.notice_version_id !== body.notice_version_id) {
          throw new HttpError(
            400,
            'notice_version_mismatch',
            'notice_version_id does not match the sdk_token',
          );
        }
      }
      const purposeVersionIds = body.decisions.map((d) => d.purpose_version_id.toLowerCase());
      if (new Set(purposeVersionIds).size !== purposeVersionIds.length) {
        throw new HttpError(400, 'duplicate_decision', 'Each purpose version may appear once');
      }
      const occurredAt = new Date(body.occurred_at);
      if (occurredAt.getTime() > Date.now() + MAX_CLOCK_SKEW_MS) {
        throw new HttpError(400, 'occurred_at_in_future', 'occurred_at is in the future');
      }
      assertRefNotReserved(body.subject_ref, ctx.kind === 'site_key');
      const refHash = subjectRefHash(hasher, body.subject_ref);
      if (token?.sub && token.sub !== refHash) {
        throw forbidden('subject_mismatch', 'subject_ref does not match the sdk_token');
      }
      await rateLimit(rt, ctx, 'events', WRITE_LIMIT);
      // A subject token, if one is sent, is verified; it is required only to decline a granted purpose.
      let proof: SubjectTokenClaims | null = null;
      const tokenHeader = request.headers.get('x-subject-token');
      if (ctx.kind === 'site_key' && tokenHeader) {
        proof = await verifySubjectToken(rt, ctx, tokenHeader);
        if (subjectRefHash(hasher, proof.sub) !== refHash) {
          throw forbidden('subject_mismatch', 'subject_ref does not match the subject token');
        }
      }

      const hashes = body.decisions.map((d) =>
        consentIdempotencyHash(hasher, {
          applicationId,
          headerKey: idemKey,
          purposeVersionId: d.purpose_version_id,
        }),
      );

      const nonceKey = `dpdp:consent:nonce:${ctx.tenantId}:${applicationId}:${body.nonce}`;
      const signedPart = { ...body, sdk_token: undefined }; // retries may carry a fresh token
      const claim = await claimNonce(
        redis,
        nonceKey,
        fingerprint(signedPart, idemKey),
        SDK_TOKEN_TTL_SECONDS,
      );
      if (claim === 'conflict') {
        throw new HttpError(409, 'nonce_reused', 'This nonce was already used for another request');
      }

      try {
        const result = await retryOnRace(() =>
          withTenant(ctx.db, async (db) => {
            // --- retry detection (hashed idempotency keys only)
            const existing = await db.consentEvent.findMany({
              where: { tenantId: ctx.tenantId, idempotencyKey: { in: hashes } },
              select: {
                idempotencyKey: true,
                subjectId: true,
                decision: true,
                receiptId: true,
                noticeVersionId: true,
                subject: { select: { refHash: true } },
              },
            });
            if (existing.length > 0) {
              const sameRequest =
                existing.length === hashes.length &&
                new Set(existing.map((e) => e.receiptId)).size === 1 &&
                existing.every((e) => {
                  const i = hashes.indexOf(e.idempotencyKey);
                  return (
                    i >= 0 &&
                    e.decision === body.decisions[i]!.decision &&
                    e.noticeVersionId === body.notice_version_id &&
                    e.subject.refHash === refHash
                  );
                });
              if (existing.length !== hashes.length) {
                throw new HttpError(
                  409,
                  'idempotency_partial_overlap',
                  'Idempotency-Key was used for some of these decisions only',
                );
              }
              if (!sameRequest) {
                throw new HttpError(
                  409,
                  'idempotency_key_reused',
                  'Idempotency-Key was used for a different request',
                );
              }
              const receipt = await db.consentReceipt.findFirstOrThrow({
                where: { tenantId: ctx.tenantId, id: existing[0]!.receiptId! },
              });
              return { receipt, created: false };
            }

            // --- validate against the notice version the person actually saw
            const notice = await db.noticeVersion.findFirst({
              where: {
                id: body.notice_version_id,
                tenantId: ctx.tenantId,
                status: { in: ['PUBLISHED', 'SUPERSEDED'] },
                notice: { applicationId },
              },
              select: {
                id: true,
                purposes: { select: { purposeVersionId: true, isOptional: true } },
              },
            });
            if (!notice) {
              throw new HttpError(
                400,
                'invalid_notice_version',
                'notice_version_id is not a published notice of this application',
              );
            }
            const versions = await db.purposeVersion.findMany({
              where: { tenantId: ctx.tenantId, id: { in: purposeVersionIds } },
              include: { purpose: { select: { id: true, key: true, status: true } } },
            });
            const summary: Schemas['ConsentDecisionEcho'][] = [];
            const resolved = body.decisions.map((d) => {
              const link = notice.purposes.find(
                (p) => p.purposeVersionId === d.purpose_version_id.toLowerCase(),
              );
              const pv = versions.find((v) => v.id === d.purpose_version_id.toLowerCase());
              if (!link || !pv) {
                throw new HttpError(
                  400,
                  'purpose_not_in_notice',
                  'A purpose version is not part of this notice version',
                );
              }
              if (pv.status !== 'APPROVED') {
                throw new HttpError(
                  400,
                  'purpose_version_not_approved',
                  'A purpose version is not approved',
                );
              }
              if (pv.purpose.status !== 'ACTIVE') {
                throw new HttpError(400, 'purpose_retired', 'A purpose is retired');
              }
              if (!link.isOptional && d.decision !== 'GRANTED') {
                throw new HttpError(
                  400,
                  'required_purpose_not_granted',
                  'A required purpose can only be granted',
                );
              }
              summary.push({
                purpose_key: pv.purpose.key,
                purpose_version: pv.version,
                decision: d.decision,
              });
              return { d, pv };
            });

            // --- one subject, one receipt, one event (and outbox row) per decision
            const subject = await upsertSubject(db, ctx.tenantId, refHash);
            if (ctx.kind === 'site_key') {
              const declined = resolved
                .filter((r) => r.d.decision === 'DECLINED')
                .map((r) => r.pv.purposeId);
              const overGrant =
                declined.length > 0 &&
                (await db.consentState.count({
                  where: {
                    tenantId: ctx.tenantId,
                    subjectId: subject.id,
                    purposeId: { in: declined },
                    decision: 'GRANTED',
                  },
                })) > 0;
              // Throwing rolls the transaction back: no subject, receipt or event row is left behind.
              if (overGrant) {
                await requireSubjectProof(rt, ctx, {
                  ref: body.subject_ref,
                  refHash,
                  sdk: token,
                  proof,
                });
              }
            }
            const receipt = await issueReceipt(db, ctx, {
              subjectId: subject.id,
              applicationId,
              noticeVersionId: notice.id,
              summary,
            });
            for (const [i, { d, pv }] of resolved.entries()) {
              await appendEvent(db, ctx, {
                subjectId: subject.id,
                purposeId: pv.purposeId,
                purposeVersionId: pv.id,
                noticeVersionId: notice.id,
                applicationId,
                receiptId: receipt.id,
                decision: d.decision,
                occurredAt,
                idempotencyKey: hashes[i]!,
              });
            }
            return { receipt, created: true };
          }),
        );
        return { status: result.created ? 201 : 200, body: receiptBody(result.receipt) };
      } catch (error) {
        // The request did not complete: let the client retry with the same nonce.
        if (claim === 'new') await redis.del(nonceKey);
        throw error;
      }
    },
  });

  // ---------------------------------------------------------------- POST /consent/withdraw
  const withdraw = defineKeyRoute({
    method: 'POST',
    path: '/api/v1/consent/withdraw',
    permission: { action: 'update', module: 'consent', essentialRights: true },
    // Site keys hold no update grant; canWithdrawConsent below is the real gate for them.
    sitePermission: { action: 'create', module: 'consent', essentialRights: true },
    body: withdrawBody,
    handler: async ({ ctx, body, request }) => {
      const idemKey = requireIdempotencyKey(request);
      const applicationId = applicationOf(ctx);
      // A browser withdrawal of an identified subject carries a subject token signed by the client's own
      // backend (B5). An anonymous visitor (the SDK's own random id) withdraws with the sdk_token alone.
      const subjectToken = request.headers.get('x-subject-token');
      if (ctx.kind === 'site_key') {
        if (body.subject_ref !== undefined) assertRefNotReserved(body.subject_ref, true);
        if (
          !subjectToken &&
          !(body.subject_ref !== undefined && isAnonymousRef(body.subject_ref))
        ) {
          throw new HttpError(401, 'subject_token_required', 'X-Subject-Token is required');
        }
      } else if (body.subject_ref !== undefined) {
        assertRefNotReserved(body.subject_ref, false);
      }
      const auth = canWithdrawConsent(hasher, ctx, { sdkToken: body.sdk_token });
      if (!auth.ok) throw auth.error;
      const token = auth.token;
      let refHash: string;
      if (ctx.kind === 'site_key') {
        await rateLimit(rt, ctx, 'withdraw', WRITE_LIMIT);
        if (subjectToken) {
          const proof = await verifySubjectToken(rt, ctx, subjectToken);
          refHash = subjectRefHash(hasher, proof.sub);
          const named =
            body.subject_ref === undefined ? refHash : subjectRefHash(hasher, body.subject_ref);
          // The sdk_token may still be bound to a subject (X-Subject-Ref): it must be the same one.
          if (named !== refHash || (token?.sub != null && token.sub !== refHash)) {
            throw forbidden('subject_mismatch', 'subject_ref does not match the subject token');
          }
          await consumeSubjectTokenJti(rt.redis, ctx.tenantId, proof);
        } else {
          // Anonymous: the sdk_token must be bound to this very subject (X-Subject-Ref on /sdk/config).
          refHash = subjectRefHash(hasher, body.subject_ref!);
          if (!token?.sub || token.sub !== refHash) {
            throw forbidden('subject_mismatch', 'The sdk_token is not bound to this subject');
          }
        }
      } else {
        if (body.subject_ref === undefined) {
          throw new HttpError(
            400,
            'subject_ref_required',
            'subject_ref is required with an API key',
          );
        }
        refHash = subjectRefHash(hasher, body.subject_ref);
        await rateLimit(rt, ctx, 'withdraw', WRITE_LIMIT);
      }

      const result = await retryOnRace(() =>
        withTenant(ctx.db, async (db) => {
          const purpose = await db.purpose.findFirst({
            where: { id: body.purpose_id, tenantId: ctx.tenantId },
            select: { id: true, key: true },
          });
          if (!purpose) throw notFound();
          const noConsent = new HttpError(
            409,
            'no_active_consent',
            'There is no granted consent to withdraw',
          );
          const subject = await db.subject.findUnique({
            where: {
              tenantId_refType_refHash: { tenantId: ctx.tenantId, refType: 'CLIENT_REF', refHash },
            },
            select: { id: true },
          });
          if (!subject) throw noConsent;
          const state = await db.consentState.findUnique({
            where: {
              tenantId_subjectId_purposeId: {
                tenantId: ctx.tenantId,
                subjectId: subject.id,
                purposeId: purpose.id,
              },
            },
            include: { lastEvent: { select: { purposeVersionId: true, noticeVersionId: true } } },
          });
          if (!state) throw noConsent;
          const purposeVersionId = state.lastEvent.purposeVersionId;
          const key = consentIdempotencyHash(hasher, {
            applicationId,
            headerKey: idemKey,
            purposeVersionId,
          });

          const prior = await db.consentEvent.findUnique({
            where: { tenantId_idempotencyKey: { tenantId: ctx.tenantId, idempotencyKey: key } },
            select: { subjectId: true, purposeId: true, decision: true, receiptId: true },
          });
          if (prior) {
            if (
              prior.subjectId !== subject.id ||
              prior.purposeId !== purpose.id ||
              prior.decision !== 'WITHDRAWN'
            ) {
              throw new HttpError(
                409,
                'idempotency_key_reused',
                'Idempotency-Key was used for a different request',
              );
            }
            const receipt = await db.consentReceipt.findFirstOrThrow({
              where: { tenantId: ctx.tenantId, id: prior.receiptId! },
            });
            return { receipt, created: false };
          }
          if (state.decision !== 'GRANTED') throw noConsent;

          const pv = await db.purposeVersion.findFirstOrThrow({
            where: { tenantId: ctx.tenantId, id: purposeVersionId },
            select: { version: true },
          });
          const noticeVersionId = token?.notice_version_id ?? state.lastEvent.noticeVersionId;
          const receipt = await issueReceipt(db, ctx, {
            subjectId: subject.id,
            applicationId,
            noticeVersionId,
            summary: [
              { purpose_key: purpose.key, purpose_version: pv.version, decision: 'WITHDRAWN' },
            ],
          });
          await appendEvent(db, ctx, {
            subjectId: subject.id,
            purposeId: purpose.id,
            purposeVersionId,
            noticeVersionId,
            applicationId,
            receiptId: receipt.id,
            decision: 'WITHDRAWN',
            occurredAt: new Date(),
            idempotencyKey: key,
          });
          return { receipt, created: true };
        }),
      );
      return { status: result.created ? 201 : 200, body: receiptBody(result.receipt) };
    },
  });

  return [sdkConfig, ...events, ...withdraw];
}
