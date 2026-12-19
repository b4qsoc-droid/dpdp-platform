/**
 * M22 retention and legal-hold routes (docs/openapi.yaml, tag governance, x-owner D3).
 *
 * Creating a rule or a hold declares the `update` action, not `create`: at module level a
 * department owner may only `create` (contribute) records, and rules and holds are legal-owner
 * decisions. Approving a rule and releasing a hold need `approve`.
 */
import { HttpError, defineRoute, type RouteDefinition } from '@dpdp/auth';
import { withTenant } from '@dpdp/database';
import { withIdempotency } from '../idempotency.js';
import { idParam, idempotencyKey, pageParams, problemResult, toHttp } from '../route-helpers.js';
import { legalHoldCreateSchema, retentionCreateSchema, retentionUpdateSchema } from './schemas.js';
import {
  approveRetentionRule,
  createLegalHold,
  createRetentionRule,
  getLegalHold,
  getRetentionRule,
  listLegalHolds,
  listRetentionRules,
  recordRetentionReview,
  releaseLegalHold,
  updateRetentionRule,
} from './service.js';

const MODULE = 'retention' as const;

function boolQuery(query: URLSearchParams, name: string): boolean | undefined {
  const v = query.get(name);
  if (v === null) return undefined;
  if (v !== 'true' && v !== 'false')
    throw new HttpError(400, 'invalid_query', `${name} must be true or false`);
  return v === 'true';
}

export function createRetentionRoutes(): RouteDefinition[] {
  const create = defineRoute({
    method: 'POST',
    path: '/api/v1/retention',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    body: retentionCreateSchema,
    handler: async ({ ctx, body, request }) => {
      const key = idempotencyKey(request);
      try {
        const result = await withTenant(ctx.db, (db) =>
          withIdempotency(db, ctx.db, { scope: 'POST /api/v1/retention', key, body }, async () => ({
            status: 201,
            body: await createRetentionRule(db, ctx.db, body),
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
    path: '/api/v1/retention',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, query }) => {
      const opts = { ...pageParams(query), active: boolQuery(query, 'active') };
      return { body: await withTenant(ctx.db, (db) => listRetentionRules(db, opts)) };
    },
  });

  const read = defineRoute({
    method: 'GET',
    path: '/api/v1/retention/:id',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, params }) => {
      const id = idParam(params);
      try {
        return { body: await withTenant(ctx.db, (db) => getRetentionRule(db, id)) };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const update = defineRoute({
    method: 'PATCH',
    path: '/api/v1/retention/:id',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    body: retentionUpdateSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        return {
          body: await withTenant(ctx.db, (db) => updateRetentionRule(db, ctx.db, id, body)),
        };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const approve = defineRoute({
    method: 'POST',
    path: '/api/v1/retention/:id/approve',
    auth: 'tenant',
    permission: { action: 'approve', module: MODULE },
    handler: async ({ ctx, params }) => {
      const id = idParam(params);
      try {
        return {
          body: await withTenant(ctx.db, (db) =>
            approveRetentionRule(db, ctx.db, { userId: ctx.userId }, id),
          ),
        };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const review = defineRoute({
    method: 'POST',
    path: '/api/v1/retention/:id/review',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    handler: async ({ ctx, params }) => {
      const id = idParam(params);
      try {
        return {
          body: await withTenant(ctx.db, (db) =>
            recordRetentionReview(db, ctx.db, { userId: ctx.userId }, id),
          ),
        };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const createHold = defineRoute({
    method: 'POST',
    path: '/api/v1/legal-holds',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    body: legalHoldCreateSchema,
    handler: async ({ ctx, body, request }) => {
      const key = idempotencyKey(request);
      try {
        const result = await withTenant(ctx.db, (db) =>
          withIdempotency(
            db,
            ctx.db,
            { scope: 'POST /api/v1/legal-holds', key, body },
            async () => ({
              status: 201,
              body: await createLegalHold(db, ctx.db, { userId: ctx.userId }, body),
            }),
          ),
        );
        return { status: result.status, body: result.body };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const listHolds = defineRoute({
    method: 'GET',
    path: '/api/v1/legal-holds',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, query }) => {
      const status = query.get('status');
      if (status !== null && status !== 'ACTIVE' && status !== 'RELEASED') {
        throw new HttpError(400, 'invalid_query', 'status must be ACTIVE or RELEASED');
      }
      const opts = {
        ...pageParams(query),
        status: (status ?? undefined) as 'ACTIVE' | 'RELEASED' | undefined,
      };
      return { body: await withTenant(ctx.db, (db) => listLegalHolds(db, opts)) };
    },
  });

  const readHold = defineRoute({
    method: 'GET',
    path: '/api/v1/legal-holds/:id',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, params }) => {
      const id = idParam(params);
      try {
        return { body: await withTenant(ctx.db, (db) => getLegalHold(db, id)) };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const release = defineRoute({
    method: 'POST',
    path: '/api/v1/legal-holds/:id/release',
    auth: 'tenant',
    permission: { action: 'approve', module: MODULE },
    handler: async ({ ctx, params }) => {
      const id = idParam(params);
      try {
        return {
          body: await withTenant(ctx.db, (db) =>
            releaseLegalHold(db, ctx.db, { userId: ctx.userId }, id),
          ),
        };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  return [create, list, read, update, approve, review, createHold, listHolds, readHold, release];
}
