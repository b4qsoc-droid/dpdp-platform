/**
 * M07: applications, domain verification and scoped server keys. Applications and domains need `manage` on
 * consent (CLIENT_ADMIN and PRIVACY_OFFICER). Server API keys need `manage` on tenant_admin (CLIENT_ADMIN
 * only), like changes to members and invitations. The list needs `read` on tenant_admin.
 */
import { randomBytes } from 'node:crypto';
import { HttpError, defineRoute, notFound, parsePage, toPage } from '@dpdp/auth';
import { generateApiKey, randomToken, sha256Hex, type LookupHasher } from '@dpdp/crypto';
import { withTenant, writeAuditEvent } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import { z } from 'zod';
import {
  DNS_RECORD_PREFIX,
  DNS_VALUE_PREFIX,
  MethodNotImplementedError,
  VerificationUnavailableError,
  type DomainVerifier,
} from './domain-verifier.js';
import { HostnameError, normaliseHostname } from './hostname.js';
import { conflictOnUnique, iso, isoOrNull, requireId } from './util.js';

export interface ApplicationDeps {
  hasher: LookupHasher;
  verifier: DomainVerifier;
}

export const API_KEY_SCOPES = ['consent:read', 'consent:write', 'notices:read'] as const;

const MANAGE = { action: 'manage', module: 'consent' } as const;
/** Server API keys stay with the tenant admin: a key acts for the whole workspace without a session. */
const MANAGE_KEYS = { action: 'manage', module: 'tenant_admin' } as const;

export function applicationRoutes({ hasher, verifier }: ApplicationDeps) {
  const list = defineRoute({
    method: 'GET',
    path: '/api/v1/applications',
    auth: 'tenant',
    permission: { action: 'read', module: 'tenant_admin' },
    handler: async ({ ctx, query }) => {
      const page = parsePage(query);
      const rows = await withTenant(ctx.db, (db) =>
        db.application.findMany({
          where: { tenantId: ctx.tenantId, ...(page.cursor ? { id: { gt: page.cursor } } : {}) },
          select: {
            id: true,
            name: true,
            environment: true,
            status: true,
            siteKey: true,
            createdAt: true,
            domains: {
              orderBy: { id: 'asc' },
              select: {
                id: true,
                hostname: true,
                method: true,
                status: true,
                verifiedAt: true,
                lastCheckedAt: true,
              },
            },
            apiKeys: {
              orderBy: { id: 'asc' },
              select: {
                id: true,
                name: true,
                prefix: true,
                scopes: true,
                expiresAt: true,
                revokedAt: true,
                rotatedFromId: true,
                createdAt: true,
              },
            },
          },
          orderBy: { id: 'asc' },
          take: page.limit + 1,
        }),
      );
      const { data, next_cursor } = toPage(rows, page.limit, (r) => r.id);
      const body: Schemas['ApplicationPage'] = {
        data: data.map((a) => ({
          id: a.id,
          name: a.name,
          environment: a.environment,
          status: a.status,
          site_key: a.siteKey,
          created_at: iso(a.createdAt),
          domains: a.domains.map((d) => ({
            id: d.id,
            hostname: d.hostname,
            method: d.method,
            status: d.status,
            verified_at: isoOrNull(d.verifiedAt),
            last_checked_at: isoOrNull(d.lastCheckedAt),
          })),
          api_keys: a.apiKeys.map((k) => ({
            id: k.id,
            name: k.name,
            prefix: k.prefix,
            scopes: k.scopes as Schemas['ApiKeyScope'][],
            expires_at: isoOrNull(k.expiresAt),
            revoked_at: isoOrNull(k.revokedAt),
            rotated_from_id: k.rotatedFromId,
            created_at: iso(k.createdAt),
          })),
        })),
        next_cursor,
      };
      return { body };
    },
  });

  const create = defineRoute({
    method: 'POST',
    path: '/api/v1/applications',
    auth: 'tenant',
    permission: MANAGE,
    body: z
      .object({
        name: z.string().trim().min(2).max(120),
        environment: z.enum(['DEVELOPMENT', 'STAGING', 'PRODUCTION']),
      })
      .strict(),
    handler: async ({ ctx, body }) => {
      const app = await withTenant(ctx.db, async (db) => {
        const created = await db.application.create({
          data: {
            tenantId: ctx.tenantId,
            name: body.name,
            environment: body.environment,
            siteKey: `sk_${randomBytes(16).toString('hex')}`,
            createdById: ctx.userId,
          },
        });
        await writeAuditEvent(db, ctx.db, {
          action: 'application.created',
          targetType: 'application',
          targetId: created.id,
          metadata: { environment: created.environment },
        });
        return created;
      });
      const response: Schemas['Application'] = {
        id: app.id,
        name: app.name,
        environment: app.environment,
        status: app.status,
        site_key: app.siteKey,
        created_at: iso(app.createdAt),
        domains: [],
        api_keys: [],
      };
      return { status: 201, body: response };
    },
  });

  const addDomain = defineRoute({
    method: 'POST',
    path: '/api/v1/applications/:id/domains',
    auth: 'tenant',
    permission: MANAGE,
    body: z
      .object({ hostname: z.string().min(1).max(300), method: z.enum(['DNS_TXT', 'HTTP_FILE']) })
      .strict(),
    handler: async ({ ctx, params, body }) => {
      const applicationId = requireId(params.id);
      const result = await withTenant(ctx.db, async (db) => {
        const app = await db.application.findFirst({
          where: { id: applicationId, tenantId: ctx.tenantId },
          select: { id: true, environment: true },
        });
        if (!app) throw notFound();
        let hostname: string;
        try {
          hostname = normaliseHostname(body.hostname, app.environment);
        } catch (error) {
          if (error instanceof HostnameError) {
            throw new HttpError(400, 'invalid_hostname', error.message);
          }
          throw error;
        }
        const token = randomToken(32);
        const domain = await conflictOnUnique(
          'domain_exists',
          'This hostname is already registered for the application',
          () =>
            db.applicationDomain.create({
              data: {
                tenantId: ctx.tenantId,
                applicationId: app.id,
                hostname,
                method: body.method,
                verificationTokenHash: sha256Hex(token),
              },
            }),
        );
        await writeAuditEvent(db, ctx.db, {
          action: 'application_domain.created',
          targetType: 'application_domain',
          targetId: domain.id,
          metadata: { applicationId: app.id, method: domain.method },
        });
        return { domain, token };
      });
      const response: Schemas['DomainCreated'] = {
        id: result.domain.id,
        hostname: result.domain.hostname,
        method: result.domain.method,
        status: result.domain.status,
        verification_token: result.token,
        dns_txt_record_name: `${DNS_RECORD_PREFIX}.${result.domain.hostname}`,
        dns_txt_record_value: `${DNS_VALUE_PREFIX}${result.token}`,
      };
      return { status: 201, body: response };
    },
  });

  const verifyDomain = defineRoute({
    method: 'POST',
    path: '/api/v1/applications/:id/domains/:domainId/verify',
    auth: 'tenant',
    permission: MANAGE,
    handler: async ({ ctx, params }) => {
      const applicationId = requireId(params.id);
      const domainId = requireId(params.domainId);
      const domain = await withTenant(ctx.db, (db) =>
        db.applicationDomain.findFirst({
          where: { id: domainId, applicationId, tenantId: ctx.tenantId },
        }),
      );
      if (!domain) throw notFound();
      if (domain.status === 'REVOKED') {
        throw new HttpError(409, 'domain_revoked', 'This domain was revoked');
      }
      // The network lookup runs outside the database transaction.
      let verified = domain.status === 'VERIFIED';
      if (!verified) {
        try {
          verified = await verifier.check({
            hostname: domain.hostname,
            method: domain.method,
            tokenHash: domain.verificationTokenHash,
          });
        } catch (error) {
          if (error instanceof MethodNotImplementedError) {
            throw new HttpError(501, 'verification_method_not_implemented', error.message);
          }
          if (error instanceof VerificationUnavailableError) {
            throw new HttpError(503, 'verification_unavailable', 'Verification is unavailable');
          }
          throw error;
        }
      }
      const checkedAt = new Date();
      const updated = await withTenant(ctx.db, async (db) => {
        const row = await db.applicationDomain.update({
          where: { tenantId_id: { tenantId: ctx.tenantId, id: domain.id } },
          data: {
            lastCheckedAt: checkedAt,
            ...(domain.status === 'VERIFIED'
              ? {}
              : verified
                ? { status: 'VERIFIED', verifiedAt: checkedAt }
                : { status: 'FAILED' }),
          },
        });
        if (domain.status !== row.status) {
          await writeAuditEvent(db, ctx.db, {
            action: verified
              ? 'application_domain.verified'
              : 'application_domain.verification_failed',
            targetType: 'application_domain',
            targetId: row.id,
            metadata: { applicationId, method: row.method },
          });
        }
        return row;
      });
      const response: Schemas['DomainVerifyResult'] = {
        id: updated.id,
        hostname: updated.hostname,
        status: updated.status,
        verified: updated.status === 'VERIFIED',
        last_checked_at: iso(checkedAt),
      };
      return { body: response };
    },
  });

  const createKey = defineRoute({
    method: 'POST',
    path: '/api/v1/applications/:id/api-keys',
    auth: 'tenant',
    permission: MANAGE_KEYS,
    body: z
      .object({
        name: z.string().trim().min(2).max(120),
        scopes: z.array(z.enum(API_KEY_SCOPES)).min(1).max(API_KEY_SCOPES.length),
        expires_at: z.iso.datetime().nullish(),
      })
      .strict()
      .refine((b) => new Set(b.scopes).size === b.scopes.length, 'duplicate scopes')
      .refine((b) => !b.expires_at || new Date(b.expires_at).getTime() > Date.now(), 'expired'),
    handler: async ({ ctx, params, body }) => {
      const applicationId = requireId(params.id);
      const key = await withTenant(ctx.db, async (db) => {
        const app = await db.application.findFirst({
          where: { id: applicationId, tenantId: ctx.tenantId },
          select: { id: true, environment: true },
        });
        if (!app) throw notFound();
        const generated = generateApiKey(
          app.environment === 'PRODUCTION' ? 'live' : 'test',
          hasher,
        );
        const row = await db.apiKey.create({
          data: {
            tenantId: ctx.tenantId,
            applicationId: app.id,
            name: body.name,
            prefix: generated.prefix,
            secretHash: generated.secretHash,
            scopes: body.scopes,
            expiresAt: body.expires_at ? new Date(body.expires_at) : null,
            createdById: ctx.userId,
          },
        });
        await writeAuditEvent(db, ctx.db, {
          action: 'api_key.created',
          targetType: 'api_key',
          targetId: row.id,
          metadata: { applicationId: app.id, scopeCount: body.scopes.length },
        });
        return { row, secret: generated.plaintext };
      });
      return { status: 201, body: keyCreated(key.row, key.secret) };
    },
  });

  const rotateKey = defineRoute({
    method: 'POST',
    path: '/api/v1/api-keys/:id/rotate',
    auth: 'tenant',
    permission: MANAGE_KEYS,
    handler: async ({ ctx, params }) => {
      const id = requireId(params.id);
      const key = await withTenant(ctx.db, async (db) => {
        const old = await db.apiKey.findFirst({ where: { id, tenantId: ctx.tenantId } });
        if (!old) throw notFound();
        if (old.revokedAt || (old.expiresAt && old.expiresAt.getTime() <= Date.now())) {
          throw new HttpError(409, 'key_not_active', 'Only an active key can be rotated');
        }
        const app = old.applicationId
          ? await db.application.findFirst({
              where: { id: old.applicationId, tenantId: ctx.tenantId },
              select: { environment: true },
            })
          : null;
        const generated = generateApiKey(
          app?.environment === 'PRODUCTION' ? 'live' : 'test',
          hasher,
        );
        const now = new Date();
        // Guarded update: two concurrent rotations cannot both succeed.
        const revoked = await db.apiKey.updateMany({
          where: { id: old.id, tenantId: ctx.tenantId, revokedAt: null },
          data: { revokedAt: now, revokedById: ctx.userId },
        });
        if (revoked.count !== 1) {
          throw new HttpError(409, 'key_not_active', 'Only an active key can be rotated');
        }
        const row = await db.apiKey.create({
          data: {
            tenantId: ctx.tenantId,
            applicationId: old.applicationId,
            name: old.name,
            prefix: generated.prefix,
            secretHash: generated.secretHash,
            scopes: old.scopes,
            expiresAt: old.expiresAt,
            rotatedFromId: old.id,
            createdById: ctx.userId,
          },
        });
        await writeAuditEvent(db, ctx.db, {
          action: 'api_key.rotated',
          targetType: 'api_key',
          targetId: row.id,
          metadata: { previousKeyId: old.id },
        });
        return { row, secret: generated.plaintext };
      });
      return { status: 201, body: keyCreated(key.row, key.secret) };
    },
  });

  const revokeKey = defineRoute({
    method: 'POST',
    path: '/api/v1/api-keys/:id/revoke',
    auth: 'tenant',
    permission: MANAGE_KEYS,
    handler: async ({ ctx, params }) => {
      const id = requireId(params.id);
      const revokedAt = new Date();
      await withTenant(ctx.db, async (db) => {
        const key = await db.apiKey.findFirst({
          where: { id, tenantId: ctx.tenantId },
          select: { id: true, revokedAt: true },
        });
        if (!key) throw notFound();
        const updated = await db.apiKey.updateMany({
          where: { id, tenantId: ctx.tenantId, revokedAt: null },
          data: { revokedAt, revokedById: ctx.userId },
        });
        if (updated.count !== 1)
          throw new HttpError(409, 'already_revoked', 'Key is already revoked');
        await writeAuditEvent(db, ctx.db, {
          action: 'api_key.revoked',
          targetType: 'api_key',
          targetId: id,
        });
      });
      const body: Schemas['ApiKeyRevoked'] = {
        id,
        status: 'REVOKED',
        revoked_at: iso(revokedAt),
      };
      return { body };
    },
  });

  return [list, create, addDomain, verifyDomain, createKey, rotateKey, revokeKey];
}

function keyCreated(
  row: {
    id: string;
    applicationId: string | null;
    name: string;
    prefix: string;
    scopes: string[];
    expiresAt: Date | null;
    rotatedFromId: string | null;
  },
  secret: string,
): Schemas['ApiKeyCreated'] {
  return {
    id: row.id,
    application_id: row.applicationId!,
    name: row.name,
    prefix: row.prefix,
    scopes: row.scopes as Schemas['ApiKeyScope'][],
    expires_at: isoOrNull(row.expiresAt),
    rotated_from_id: row.rotatedFromId,
    secret,
  };
}
