/**
 * M29 evidence and M38 review routes (docs/openapi.yaml, tag governance, x-owner D3).
 * The submitter owns an evidence item for object-level checks. Review needs the `approve`
 * action, so consultants and auditors can never approve. Object storage is injected by the app.
 */
import { HttpError, can, defineRoute, forbidden, type RouteDefinition } from '@dpdp/auth';
import { isUuid, withTenant } from '@dpdp/database';
import { withIdempotency } from '../idempotency.js';
import { idParam, idempotencyKey, pageParams, problemResult, toHttp } from '../route-helpers.js';
import type { ObjectStorage } from '../storage/types.js';
import {
  EVIDENCE_STATUSES,
  evidenceCreateSchema,
  linkTargetSchema,
  reviewSchema,
  uploadStartSchema,
} from './schemas.js';
import {
  createDownloadUrl,
  createEvidence,
  getEvidence,
  getEvidenceAccessFacts,
  linkEvidence,
  listEvidence,
  reviewEvidence,
  startUpload,
} from './service.js';

const MODULE = 'evidence' as const;

export interface EvidenceRouteDeps {
  /** Built on first use, so a missing S3 setting only affects the routes that need files. */
  storage: () => ObjectStorage;
}

function filters(query: URLSearchParams) {
  const status = query.get('status');
  if (status !== null && !(EVIDENCE_STATUSES as readonly string[]).includes(status)) {
    throw new HttpError(
      400,
      'invalid_query',
      `status must be one of ${EVIDENCE_STATUSES.join(', ')}`,
    );
  }
  const controlId = query.get('control_id');
  if (controlId !== null && !isUuid(controlId)) {
    throw new HttpError(400, 'invalid_query', 'control_id must be a UUID');
  }
  return { status: status ?? undefined, controlId: controlId ?? undefined };
}

export function createEvidenceRoutes({ storage }: EvidenceRouteDeps): RouteDefinition[] {
  const startUploadRoute = defineRoute({
    method: 'POST',
    path: '/api/v1/evidence/uploads',
    auth: 'tenant',
    permission: { action: 'create', module: MODULE },
    body: uploadStartSchema,
    handler: async ({ ctx, body }) => {
      try {
        const result = await withTenant(ctx.db, (db) =>
          startUpload(db, ctx.db, { userId: ctx.userId }, storage(), body),
        );
        return { status: 201, body: result };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const create = defineRoute({
    method: 'POST',
    path: '/api/v1/evidence',
    auth: 'tenant',
    permission: { action: 'create', module: MODULE },
    body: evidenceCreateSchema,
    handler: async ({ ctx, body, request }) => {
      const key = idempotencyKey(request);
      try {
        const result = await withTenant(ctx.db, (db) =>
          withIdempotency(db, ctx.db, { scope: 'POST /api/v1/evidence', key, body }, async () => ({
            status: 201,
            body: await createEvidence(db, ctx.db, { userId: ctx.userId }, storage(), body),
          })),
        );
        return { status: result.status, body: result.body };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const list = defineRoute({
    method: 'GET',
    path: '/api/v1/evidence',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, query }) => {
      const opts = { ...pageParams(query), ...filters(query) };
      return { body: await withTenant(ctx.db, (db) => listEvidence(db, opts)) };
    },
  });

  const read = defineRoute({
    method: 'GET',
    path: '/api/v1/evidence/:id',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, params }) => {
      const id = idParam(params);
      try {
        const body = await withTenant(ctx.db, async (db) => {
          const facts = await getEvidenceAccessFacts(db, id);
          const decision = can(ctx, 'read', { module: MODULE, ...facts });
          if (!decision.allowed) throw forbidden(decision.reason);
          return getEvidence(db, id);
        });
        return { body };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const link = defineRoute({
    method: 'POST',
    path: '/api/v1/evidence/:id/links',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    body: linkTargetSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        const view = await withTenant(ctx.db, async (db) => {
          const facts = await getEvidenceAccessFacts(db, id);
          const decision = can(ctx, 'update', { module: MODULE, ...facts });
          if (!decision.allowed) throw forbidden(decision.reason);
          return linkEvidence(db, ctx.db, { userId: ctx.userId }, id, body);
        });
        return { status: 201, body: view };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const review = defineRoute({
    method: 'POST',
    path: '/api/v1/evidence/:id/review',
    auth: 'tenant',
    permission: { action: 'approve', module: MODULE },
    body: reviewSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        const view = await withTenant(ctx.db, async (db) => {
          const facts = await getEvidenceAccessFacts(db, id);
          const decision = can(ctx, 'approve', { module: MODULE, ...facts });
          if (!decision.allowed) throw forbidden(decision.reason);
          return reviewEvidence(db, ctx.db, { userId: ctx.userId }, id, body);
        });
        return { body: view };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const download = defineRoute({
    method: 'GET',
    path: '/api/v1/evidence/:id/download',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, params }) => {
      const id = idParam(params);
      try {
        const body = await withTenant(ctx.db, async (db) => {
          const facts = await getEvidenceAccessFacts(db, id);
          const decision = can(ctx, 'read', { module: MODULE, ...facts });
          if (!decision.allowed) throw forbidden(decision.reason);
          return createDownloadUrl(db, ctx.db, storage(), id);
        });
        return { body };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  return [startUploadRoute, create, list, read, link, review, download];
}
