/**
 * M25 risk register and DPIA routes (docs/openapi.yaml, tag governance, x-owner D3).
 * Accepting a risk and approving a DPIA need the `approve` action, which records the approver.
 */
import { HttpError, can, defineRoute, forbidden, type RouteDefinition } from '@dpdp/auth';
import { withTenant } from '@dpdp/database';
import { withIdempotency } from '../idempotency.js';
import { idParam, idempotencyKey, pageParams, problemResult, toHttp } from '../route-helpers.js';
import {
  DPIA_STATUSES,
  RISK_STATUSES,
  dpiaCreateSchema,
  dpiaTransitionSchema,
  dpiaUpdateSchema,
  riskCreateSchema,
  riskTransitionSchema,
  riskUpdateSchema,
  type DpiaStatus,
  type RiskStatus,
} from './schemas.js';
import {
  createDpia,
  createRisk,
  getDpia,
  getRisk,
  getRiskAccessFacts,
  listDpias,
  listRisks,
  transitionDpia,
  transitionRisk,
  updateDpia,
  updateRisk,
} from './service.js';

function statusParam<T extends string>(
  query: URLSearchParams,
  allowed: readonly T[],
): T | undefined {
  const v = query.get('status');
  if (v === null) return undefined;
  if (!(allowed as readonly string[]).includes(v)) {
    throw new HttpError(400, 'invalid_query', `status must be one of ${allowed.join(', ')}`);
  }
  return v as T;
}

export function createRiskRoutes(): RouteDefinition[] {
  const createRiskRoute = defineRoute({
    method: 'POST',
    path: '/api/v1/risks',
    auth: 'tenant',
    permission: { action: 'create', module: 'risk' },
    body: riskCreateSchema,
    handler: async ({ ctx, body, request }) => {
      const key = idempotencyKey(request);
      try {
        const result = await withTenant(ctx.db, (db) =>
          withIdempotency(db, ctx.db, { scope: 'POST /api/v1/risks', key, body }, async () => ({
            status: 201,
            body: await createRisk(db, ctx.db, body),
          })),
        );
        return { status: result.status, body: result.body };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const listRisksRoute = defineRoute({
    method: 'GET',
    path: '/api/v1/risks',
    auth: 'tenant',
    permission: { action: 'read', module: 'risk' },
    handler: async ({ ctx, query }) => {
      const opts = { ...pageParams(query), status: statusParam<RiskStatus>(query, RISK_STATUSES) };
      return { body: await withTenant(ctx.db, (db) => listRisks(db, opts)) };
    },
  });

  const readRisk = defineRoute({
    method: 'GET',
    path: '/api/v1/risks/:id',
    auth: 'tenant',
    permission: { action: 'read', module: 'risk' },
    handler: async ({ ctx, params }) => {
      const id = idParam(params);
      try {
        const body = await withTenant(ctx.db, async (db) => {
          const facts = await getRiskAccessFacts(db, id);
          const decision = can(ctx, 'read', { module: 'risk', ...facts });
          if (!decision.allowed) throw forbidden(decision.reason);
          return getRisk(db, id);
        });
        return { body };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const updateRiskRoute = defineRoute({
    method: 'PATCH',
    path: '/api/v1/risks/:id',
    auth: 'tenant',
    permission: { action: 'update', module: 'risk' },
    body: riskUpdateSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        const view = await withTenant(ctx.db, async (db) => {
          const facts = await getRiskAccessFacts(db, id);
          const decision = can(ctx, 'update', { module: 'risk', ...facts });
          if (!decision.allowed) throw forbidden(decision.reason);
          return updateRisk(db, ctx.db, id, body);
        });
        return { body: view };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const transitionRiskRoute = defineRoute({
    method: 'POST',
    path: '/api/v1/risks/:id/transitions',
    auth: 'tenant',
    permission: { action: 'update', module: 'risk' },
    body: riskTransitionSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        const view = await withTenant(ctx.db, async (db) => {
          const facts = await getRiskAccessFacts(db, id);
          const action = body.to_status === 'ACCEPTED' ? 'approve' : 'update';
          const decision = can(ctx, action, { module: 'risk', ...facts });
          if (!decision.allowed) throw forbidden(decision.reason);
          return transitionRisk(db, ctx.db, { userId: ctx.userId }, id, body.to_status);
        });
        return { body: view };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const createDpiaRoute = defineRoute({
    method: 'POST',
    path: '/api/v1/dpias',
    auth: 'tenant',
    permission: { action: 'create', module: 'dpia' },
    body: dpiaCreateSchema,
    handler: async ({ ctx, body, request }) => {
      const key = idempotencyKey(request);
      try {
        const result = await withTenant(ctx.db, (db) =>
          withIdempotency(db, ctx.db, { scope: 'POST /api/v1/dpias', key, body }, async () => ({
            status: 201,
            body: await createDpia(db, ctx.db, body),
          })),
        );
        return { status: result.status, body: result.body };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const listDpiasRoute = defineRoute({
    method: 'GET',
    path: '/api/v1/dpias',
    auth: 'tenant',
    permission: { action: 'read', module: 'dpia' },
    handler: async ({ ctx, query }) => {
      const opts = { ...pageParams(query), status: statusParam<DpiaStatus>(query, DPIA_STATUSES) };
      return { body: await withTenant(ctx.db, (db) => listDpias(db, opts)) };
    },
  });

  const readDpia = defineRoute({
    method: 'GET',
    path: '/api/v1/dpias/:id',
    auth: 'tenant',
    permission: { action: 'read', module: 'dpia' },
    handler: async ({ ctx, params }) => {
      const id = idParam(params);
      try {
        return { body: await withTenant(ctx.db, (db) => getDpia(db, id)) };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const updateDpiaRoute = defineRoute({
    method: 'PATCH',
    path: '/api/v1/dpias/:id',
    auth: 'tenant',
    permission: { action: 'update', module: 'dpia' },
    body: dpiaUpdateSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        return { body: await withTenant(ctx.db, (db) => updateDpia(db, ctx.db, id, body)) };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const transitionDpiaRoute = defineRoute({
    method: 'POST',
    path: '/api/v1/dpias/:id/transitions',
    auth: 'tenant',
    permission: { action: 'update', module: 'dpia' },
    body: dpiaTransitionSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        const view = await withTenant(ctx.db, async (db) => {
          if (body.to_status === 'APPROVED') {
            const decision = can(ctx, 'approve', { module: 'dpia' });
            if (!decision.allowed) throw forbidden(decision.reason);
          }
          return transitionDpia(db, ctx.db, { userId: ctx.userId }, id, body.to_status);
        });
        return { body: view };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  return [
    createRiskRoute,
    listRisksRoute,
    readRisk,
    updateRiskRoute,
    transitionRiskRoute,
    createDpiaRoute,
    listDpiasRoute,
    readDpia,
    updateDpiaRoute,
    transitionDpiaRoute,
  ];
}
