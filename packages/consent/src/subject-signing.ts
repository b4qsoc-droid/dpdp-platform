/**
 * B5: per-application subject-signing secrets (list, create, rotate, revoke). `manage` on consent
 * (CLIENT_ADMIN and PRIVACY_OFFICER), the same grant as applications and domains. The secret is returned
 * once and kept ENCRYPTED (the server must recompute the HMAC of a subject token, see subject-token.ts);
 * the list never shows it. At most two are active per application,
 * so a rotation can overlap: the old secret works until it is revoked.
 */
import { randomBytes } from 'node:crypto';
import { HttpError, defineRoute, notFound } from '@dpdp/auth';
import type { EnvelopeCipher } from '@dpdp/crypto';
import { withTenant, writeAuditEvent, type TenantDb } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import { SUBJECT_SECRET_CONTEXT } from './subject-token.js';
import { iso, isoOrNull, requireId } from './util.js';

const MANAGE = { action: 'manage', module: 'consent' } as const;
export const MAX_ACTIVE_SIGNING_SECRETS = 2;

type Row = {
  id: string;
  applicationId: string;
  kid: string;
  prefix: string;
  rotatedFromId: string | null;
  revokedAt: Date | null;
  createdAt: Date;
};

const present = (r: Row): Schemas['SubjectSigningSecret'] => ({
  id: r.id,
  application_id: r.applicationId,
  kid: r.kid,
  prefix: r.prefix,
  status: r.revokedAt ? 'REVOKED' : 'ACTIVE',
  rotated_from_id: r.rotatedFromId,
  created_at: iso(r.createdAt),
  revoked_at: isoOrNull(r.revokedAt),
});

const SELECT = {
  id: true,
  applicationId: true,
  kid: true,
  prefix: true,
  rotatedFromId: true,
  revokedAt: true,
  createdAt: true,
} as const;

export function signingSecretRoutes({ cipher }: { cipher: () => EnvelopeCipher }) {
  /** Serialises changes of one application's secrets so two requests cannot both take the last slot. */
  async function lockApplication(db: TenantDb, tenantId: string, applicationId: string) {
    const rows = await db.$queryRaw<{ id: string }[]>`
      SELECT id FROM applications WHERE id = ${applicationId}::uuid AND tenant_id = ${tenantId}::uuid FOR UPDATE`;
    if (rows.length !== 1) throw notFound();
  }

  async function issue(
    db: TenantDb,
    userId: string,
    ctxDb: Parameters<typeof writeAuditEvent>[1],
    tenantId: string,
    applicationId: string,
    rotatedFromId: string | null,
    secretEnc: Uint8Array<ArrayBuffer>,
    kid: string,
  ) {
    const active = await db.subjectSigningSecret.count({
      where: { tenantId, applicationId, revokedAt: null },
    });
    if (active >= MAX_ACTIVE_SIGNING_SECRETS) {
      throw new HttpError(
        409,
        'max_active_secrets',
        `At most ${MAX_ACTIVE_SIGNING_SECRETS} secrets can be active; revoke one first`,
      );
    }
    const row = await db.subjectSigningSecret.create({
      data: {
        tenantId,
        applicationId,
        kid,
        prefix: `sss_${kid.slice(0, 8)}`,
        secretEnc,
        rotatedFromId,
        createdById: userId,
      },
      select: SELECT,
    });
    await writeAuditEvent(db, ctxDb, {
      action: rotatedFromId ? 'subject_signing_secret.rotated' : 'subject_signing_secret.created',
      targetType: 'subject_signing_secret',
      targetId: row.id,
      metadata: { applicationId, ...(rotatedFromId ? { previousSecretId: rotatedFromId } : {}) },
    });
    return row;
  }

  /** A fresh kid and secret, the secret already encrypted for this tenant. */
  async function material(tenantId: string) {
    const secret = randomBytes(32).toString('hex');
    return {
      kid: randomBytes(8).toString('hex'),
      secret,
      secretEnc: new Uint8Array(await cipher().encrypt(secret, SUBJECT_SECRET_CONTEXT(tenantId))),
    };
  }

  const list = defineRoute({
    method: 'GET',
    path: '/api/v1/applications/:id/subject-signing-secrets',
    auth: 'tenant',
    permission: MANAGE,
    handler: async ({ ctx, params }) => {
      const applicationId = requireId(params.id);
      const rows = await withTenant(ctx.db, async (db) => {
        const app = await db.application.findFirst({
          where: { id: applicationId, tenantId: ctx.tenantId },
          select: { id: true },
        });
        if (!app) throw notFound();
        return db.subjectSigningSecret.findMany({
          where: { tenantId: ctx.tenantId, applicationId },
          orderBy: { id: 'desc' },
          take: 100,
          select: SELECT,
        });
      });
      const body: Schemas['SubjectSigningSecretList'] = { data: rows.map(present) };
      return { body };
    },
  });

  const create = defineRoute({
    method: 'POST',
    path: '/api/v1/applications/:id/subject-signing-secrets',
    auth: 'tenant',
    permission: MANAGE,
    handler: async ({ ctx, params }) => {
      const applicationId = requireId(params.id);
      const m = await material(ctx.tenantId);
      const row = await withTenant(ctx.db, async (db) => {
        await lockApplication(db, ctx.tenantId, applicationId);
        return issue(db, ctx.userId, ctx.db, ctx.tenantId, applicationId, null, m.secretEnc, m.kid);
      });
      const body: Schemas['SubjectSigningSecretCreated'] = {
        ...present(row),
        status: 'ACTIVE',
        revoked_at: null,
        secret: m.secret,
      };
      return { status: 201, body };
    },
  });

  const rotate = defineRoute({
    method: 'POST',
    path: '/api/v1/subject-signing-secrets/:id/rotate',
    auth: 'tenant',
    permission: MANAGE,
    handler: async ({ ctx, params }) => {
      const id = requireId(params.id);
      const m = await material(ctx.tenantId);
      const row = await withTenant(ctx.db, async (db) => {
        const old = await db.subjectSigningSecret.findFirst({
          where: { id, tenantId: ctx.tenantId },
          select: { id: true, applicationId: true },
        });
        if (!old) throw notFound();
        await lockApplication(db, ctx.tenantId, old.applicationId);
        const current = await db.subjectSigningSecret.findFirst({
          where: { id, tenantId: ctx.tenantId, revokedAt: null },
          select: { id: true },
        });
        if (!current) {
          throw new HttpError(409, 'secret_not_active', 'Only an active secret can be rotated');
        }
        return issue(
          db,
          ctx.userId,
          ctx.db,
          ctx.tenantId,
          old.applicationId,
          id,
          m.secretEnc,
          m.kid,
        );
      });
      const body: Schemas['SubjectSigningSecretCreated'] = {
        ...present(row),
        status: 'ACTIVE',
        revoked_at: null,
        secret: m.secret,
      };
      return { status: 201, body };
    },
  });

  const revoke = defineRoute({
    method: 'POST',
    path: '/api/v1/subject-signing-secrets/:id/revoke',
    auth: 'tenant',
    permission: MANAGE,
    handler: async ({ ctx, params }) => {
      const id = requireId(params.id);
      const revokedAt = new Date();
      await withTenant(ctx.db, async (db) => {
        const row = await db.subjectSigningSecret.findFirst({
          where: { id, tenantId: ctx.tenantId },
          select: { id: true, applicationId: true },
        });
        if (!row) throw notFound();
        const done = await db.subjectSigningSecret.updateMany({
          where: { id, tenantId: ctx.tenantId, revokedAt: null },
          data: { revokedAt, revokedById: ctx.userId },
        });
        if (done.count !== 1) {
          throw new HttpError(409, 'already_revoked', 'The secret is already revoked');
        }
        await writeAuditEvent(db, ctx.db, {
          action: 'subject_signing_secret.revoked',
          targetType: 'subject_signing_secret',
          targetId: id,
          metadata: { applicationId: row.applicationId },
        });
      });
      const body: Schemas['SubjectSigningSecretRevoked'] = {
        id,
        status: 'REVOKED',
        revoked_at: iso(revokedAt),
      };
      return { body };
    },
  });

  return [list, create, rotate, revoke];
}
