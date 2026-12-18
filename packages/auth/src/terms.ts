/**
 * Platform agreements (M02): which versions are current, which a user must accept, and recording
 * that acceptance. Agreement text is legal content owned by the legal owner; this module only
 * tracks versions and acceptances.
 */
import { isUuid, withUser, type AgreementType, type TenantDb } from '@dpdp/database';
import { mintUserContext } from '@dpdp/database/internal';
import type { Schemas } from '@dpdp/shared-types';
import { HttpError, notFound } from './errors.js';

/** Accepted by the user personally, before a workspace exists. */
export const USER_AGREEMENT_TYPES: readonly AgreementType[] = [
  'TERMS_OF_SERVICE',
  'PLATFORM_PRIVACY_NOTICE',
];
/** Recorded for the workspace when it is created (TenantAgreement). */
export const WORKSPACE_AGREEMENT_TYPES: readonly AgreementType[] = ['DATA_PROCESSING_AGREEMENT'];
const TRACKED_TYPES: readonly AgreementType[] = [
  ...USER_AGREEMENT_TYPES,
  ...WORKSPACE_AGREEMENT_TYPES,
];

export interface CurrentAgreement {
  id: string;
  type: AgreementType;
  version: string;
  title: string;
  contentHash: string;
  effectiveAt: Date;
}

/**
 * The current version of each tracked type: the newest document whose effective_at is not in the
 * future. Ordered by effective_at, then creation time, then id, so the choice is deterministic.
 * A type with no effective document is absent from the result.
 */
export async function loadCurrentAgreements(
  db: TenantDb,
  now: Date = new Date(),
): Promise<Map<AgreementType, CurrentAgreement>> {
  const rows = await db.agreementDocument.findMany({
    where: { type: { in: [...TRACKED_TYPES] }, effectiveAt: { lte: now } },
    orderBy: [{ effectiveAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
    distinct: ['type'],
    select: {
      id: true,
      type: true,
      version: true,
      title: true,
      contentHash: true,
      effectiveAt: true,
    },
  });
  return new Map(rows.map((r) => [r.type, r]));
}

export interface RequiredTerms {
  /** Current DPA, recorded for the new workspace. */
  dpa: CurrentAgreement;
}

/**
 * Refuses unless every user-scoped agreement is configured and accepted by `userId` at its CURRENT
 * version, and a current DPA exists. Deny by default: missing configuration is a refusal, never a pass.
 * Runs inside the caller's transaction, so acceptance and provisioning see one snapshot.
 */
export async function requireCurrentTermsAccepted(
  db: TenantDb,
  userId: string,
  now: Date = new Date(),
): Promise<RequiredTerms> {
  const current = await loadCurrentAgreements(db, now);
  const dpa = current.get('DATA_PROCESSING_AGREEMENT');
  const userDocs = USER_AGREEMENT_TYPES.map((t) => current.get(t));
  if (!dpa || userDocs.some((d) => !d)) {
    throw new HttpError(
      503,
      'agreements_unavailable',
      'The current agreements are not configured. Contact support.',
    );
  }
  const accepted = await db.termsAcceptance.findMany({
    where: { userId, agreementDocumentId: { in: userDocs.map((d) => d!.id) } },
    select: { agreementDocumentId: true },
  });
  const acceptedIds = new Set(accepted.map((a) => a.agreementDocumentId));
  if (userDocs.some((d) => !acceptedIds.has(d!.id))) {
    throw new HttpError(
      403,
      'terms_not_accepted',
      'Accept the current terms of service and platform privacy notice first (GET /api/v1/terms/current)',
    );
  }
  return { dpa };
}

export async function getCurrentTerms(userId: string): Promise<Schemas['CurrentTermsResponse']> {
  return withUser(mintUserContext(userId), async (db) => {
    const current = await loadCurrentAgreements(db);
    const acceptances = await db.termsAcceptance.findMany({
      where: { userId, agreementDocumentId: { in: [...current.values()].map((c) => c.id) } },
      select: { agreementDocumentId: true, acceptedAt: true },
    });
    const acceptedAt = new Map(acceptances.map((a) => [a.agreementDocumentId, a.acceptedAt]));
    return {
      data: TRACKED_TYPES.flatMap((type) => {
        const doc = current.get(type);
        if (!doc) return [];
        const scope = USER_AGREEMENT_TYPES.includes(type) ? 'USER' : 'WORKSPACE';
        const at = scope === 'USER' ? (acceptedAt.get(doc.id) ?? null) : null;
        return [
          {
            agreement_document_id: doc.id,
            type: doc.type,
            version: doc.version,
            title: doc.title,
            content_hash: doc.contentHash,
            effective_at: doc.effectiveAt.toISOString(),
            acceptance_scope: scope,
            accepted: at !== null,
            accepted_at: at ? at.toISOString() : null,
          },
        ];
      }),
    };
  });
}

/**
 * The text of one agreement version, for any signed-in user. Only versions that have taken effect
 * are readable, so a draft that is not yet current is never exposed; an unknown, malformed or
 * not-yet-effective id is a 404.
 */
export async function getAgreementDocument(
  userId: string,
  id: string,
): Promise<Schemas['AgreementDocument']> {
  if (!isUuid(id)) throw notFound();
  return withUser(mintUserContext(userId), async (db) => {
    const doc = await db.agreementDocument.findFirst({
      where: { id, effectiveAt: { lte: new Date() } },
      select: {
        id: true,
        type: true,
        version: true,
        title: true,
        contentHash: true,
        effectiveAt: true,
        body: true,
      },
    });
    if (!doc) throw notFound();
    return {
      agreement_document_id: doc.id,
      type: doc.type,
      version: doc.version,
      title: doc.title,
      content_hash: doc.contentHash,
      effective_at: doc.effectiveAt.toISOString(),
      body: doc.body,
    };
  });
}

export interface AcceptTermsInput {
  userId: string;
  agreementDocumentIds: readonly string[];
  ipHash: string | null;
  userAgentHash: string | null;
}

/**
 * Records acceptance of CURRENT, user-scoped versions. All-or-nothing: one bad id refuses the whole
 * request and records nothing. Re-accepting is a no-op that keeps the original timestamp.
 */
export async function acceptTerms(
  input: AcceptTermsInput,
): Promise<Schemas['AcceptTermsResponse']> {
  const ids = [...new Set(input.agreementDocumentIds)];
  return withUser(mintUserContext(input.userId), async (db) => {
    const current = await loadCurrentAgreements(db);
    const docs = await db.agreementDocument.findMany({
      where: { id: { in: ids } },
      select: { id: true, type: true, version: true },
    });
    const byId = new Map(docs.map((d) => [d.id, d]));
    const currentIds = new Set([...current.values()].map((c) => c.id));
    for (const id of ids) {
      const doc = byId.get(id);
      if (!doc || !currentIds.has(id)) {
        throw new HttpError(
          422,
          'agreement_not_current',
          'Only the current effective version of an agreement can be accepted',
        );
      }
      if (!USER_AGREEMENT_TYPES.includes(doc.type)) {
        throw new HttpError(
          422,
          'agreement_not_user_acceptable',
          'This agreement is recorded for the workspace when it is created, not by the user',
        );
      }
    }
    await db.termsAcceptance.createMany({
      data: ids.map((agreementDocumentId) => ({
        userId: input.userId,
        agreementDocumentId,
        ipHash: input.ipHash,
        userAgentHash: input.userAgentHash,
      })),
      skipDuplicates: true,
    });
    const rows = await db.termsAcceptance.findMany({
      where: { userId: input.userId, agreementDocumentId: { in: ids } },
      select: { agreementDocumentId: true, acceptedAt: true },
      orderBy: { agreementDocumentId: 'asc' },
    });
    return {
      data: rows.map((r) => {
        const doc = byId.get(r.agreementDocumentId)!;
        return {
          agreement_document_id: r.agreementDocumentId,
          type: doc.type,
          version: doc.version,
          accepted_at: r.acceptedAt.toISOString(),
        };
      }),
    };
  });
}
