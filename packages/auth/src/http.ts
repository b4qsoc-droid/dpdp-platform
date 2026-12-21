/**
 * Framework-agnostic route layer on Web Request/Response (works as Next.js App Router route
 * handlers in Step 7). Every route declares how it authenticates; tenant, API-key and
 * site-key routes must also declare the permission they need. Undeclared = refused.
 */
import { randomUUID } from 'node:crypto';
import { errorFields } from '@dpdp/logging';
import { isUuid } from '@dpdp/database';
import { PAGINATION, type ErrorEnvelope } from '@dpdp/shared-types';
import type { z } from 'zod';
import type {
  ApiKeyRequestContext,
  PlatformRequestContext,
  PublicRequestContext,
  SessionRequestContext,
  SiteKeyRequestContext,
  TenantRequestContext,
} from './context.js';
import { applyCors, answerPreflight, type CorsState } from './cors.js';
import { HttpError, forbidden, notFound, unauthenticated } from './errors.js';
import { logger } from './log.js';
import {
  can,
  canPlatform,
  type Action,
  type Decision,
  type ModuleKey,
  type PlatformAction,
} from './rbac.js';
import {
  recordSupportUse,
  resolveApiKeyContext,
  resolvePlatformContext,
  resolveSession,
  resolveSiteKeyContext,
  resolveTenantContext,
  type ResolverDeps,
} from './resolve.js';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface JsonResult {
  status?: number;
  body: unknown;
  /** Extra response headers (e.g. a short Cache-Control on GET /sdk/config). Overrides the defaults. */
  headers?: Readonly<Record<string, string>>;
}

interface HandlerArgs<C, B> {
  ctx: C;
  params: Readonly<Record<string, string>>;
  body: B;
  /** Query string. Never a source of tenant identity. */
  query: URLSearchParams;
  request: Request;
}

export interface PageRequest {
  /** Keyset cursor: the last id of the previous page (UUIDv7, so ordered by creation). */
  cursor: string | null;
  limit: number;
}

/** Parses `?cursor=&limit=` (blueprint section 15). Invalid values are a 400, not a silent default. */
export function parsePage(query: URLSearchParams): PageRequest {
  const rawLimit = query.get('limit');
  const limit = rawLimit === null ? PAGINATION.defaultLimit : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > PAGINATION.maxLimit) {
    throw new HttpError(
      400,
      'invalid_query',
      `limit must be an integer from 1 to ${PAGINATION.maxLimit}`,
    );
  }
  const cursor = query.get('cursor');
  if (cursor !== null && !isUuid(cursor))
    throw new HttpError(400, 'invalid_query', 'cursor is invalid');
  return { cursor, limit };
}

/** Builds a page from `limit + 1` fetched rows. */
export function toPage<T>(
  rows: T[],
  limit: number,
  idOf: (row: T) => string,
): { data: T[]; next_cursor: string | null } {
  const data = rows.slice(0, limit);
  return {
    data,
    next_cursor: rows.length > limit && data.length ? idOf(data[data.length - 1]!) : null,
  };
}

interface BaseRoute<C, S extends z.ZodType | undefined> {
  method: HttpMethod;
  /** e.g. "/api/v1/tenant/members/:membershipId/revoke". Must not carry a tenant id. */
  path: string;
  body?: S;
  handler: (
    args: HandlerArgs<C, S extends z.ZodType ? z.infer<S> : undefined>,
  ) => Promise<JsonResult>;
}

export interface Permission {
  action: Action;
  module: ModuleKey;
  /**
   * Data Principal rights or consent withdrawal (privacy centre, withdrawal). Such a route stays
   * reachable while the tenant is suspended or offboarding and when its subscription has expired.
   * It still needs the module entitlement and the credential's own permission.
   */
  essentialRights?: boolean;
  /** The route touches only the caller's own rows (see Resource.ownData). Tenant routes only. */
  ownData?: boolean;
}

export type RouteDefinition =
  | (BaseRoute<PublicRequestContext, z.ZodType | undefined> & { auth: 'public' })
  | (BaseRoute<SessionRequestContext, z.ZodType | undefined> & { auth: 'session' })
  | (BaseRoute<TenantRequestContext, z.ZodType | undefined> & {
      auth: 'tenant';
      permission: Permission;
      /**
       * The handler enforces the object-level scope itself. For an owner-scoped role (department owner)
       * the route-level check passes the caller as the owner, so role grants, MFA, entitlement, tenant
       * status and subscription are still checked here; the handler must then list only the caller's own
       * objects and treat anything else as not found (see compliance-routes.ts `ownerScope`).
       */
      objectScoped?: boolean;
      /**
       * Audit-scoped reads (audits and findings); other roles are unaffected. Role grant, MFA, entitlement
       * and tenant status are checked here, and an auditor with no AUDIT scope is refused.
       * When the path names the audit (`auditIdParam`), that id is checked here and an audit outside the
       * auditor's scope is 404. Otherwise (lists, and objects that belong to an audit) the check passes one
       * scoped audit to mean 'has an engagement', and the handler MUST narrow the list or check the
       * object's own audit with can(ctx, action, { module, auditId }).
       */
      auditScoped?: boolean;
      /** Path parameter that holds the audit id, on an `auditScoped` route. */
      auditIdParam?: string;
    })
  | (BaseRoute<PlatformRequestContext, z.ZodType | undefined> & {
      auth: 'platform';
      platformPermission: PlatformAction;
    })
  | (BaseRoute<ApiKeyRequestContext, z.ZodType | undefined> & {
      auth: 'api_key';
      permission: Permission;
    })
  | (BaseRoute<SiteKeyRequestContext, z.ZodType | undefined> & {
      auth: 'site_key';
      permission: Permission;
    });

type AuthMode = RouteDefinition['auth'];

const TENANT_IN_PATH = /:(tenant|tenantId|tenant_id)\b/i;

const resourceOf = (
  permission: Permission,
  ownerUserId?: string | null,
  auditId?: string | null,
) => ({
  module: permission.module,
  ...(auditId ? { auditId } : {}),
  ...(permission.essentialRights ? { essentialRights: true } : {}),
  ...(permission.ownData ? { ownData: true } : {}),
  ...(ownerUserId ? { ownerUserId } : {}),
});

export function defineRoute<S extends z.ZodType | undefined = undefined>(
  route: BaseRoute<PublicRequestContext, S> & { auth: 'public' },
): RouteDefinition;
export function defineRoute<S extends z.ZodType | undefined = undefined>(
  route: BaseRoute<SessionRequestContext, S> & { auth: 'session' },
): RouteDefinition;
export function defineRoute<S extends z.ZodType | undefined = undefined>(
  route: BaseRoute<TenantRequestContext, S> & {
    auth: 'tenant';
    permission: Permission;
    objectScoped?: boolean;
    auditScoped?: boolean;
    auditIdParam?: string;
  },
): RouteDefinition;
export function defineRoute<S extends z.ZodType | undefined = undefined>(
  route: BaseRoute<PlatformRequestContext, S> & {
    auth: 'platform';
    platformPermission: PlatformAction;
  },
): RouteDefinition;
export function defineRoute<S extends z.ZodType | undefined = undefined>(
  route: BaseRoute<ApiKeyRequestContext, S> & { auth: 'api_key'; permission: Permission },
): RouteDefinition;
export function defineRoute<S extends z.ZodType | undefined = undefined>(
  route: BaseRoute<SiteKeyRequestContext, S> & { auth: 'site_key'; permission: Permission },
): RouteDefinition;
export function defineRoute(route: RouteDefinition): RouteDefinition {
  const needsPermission: AuthMode[] = ['tenant', 'api_key', 'site_key'];
  if (needsPermission.includes(route.auth) && !('permission' in route && route.permission)) {
    throw new Error(
      `Route ${route.method} ${route.path}: ${route.auth} routes must declare a permission`,
    );
  }
  if (route.auth === 'platform' && !route.platformPermission) {
    throw new Error(
      `Route ${route.method} ${route.path}: platform routes must declare a platformPermission`,
    );
  }
  if (TENANT_IN_PATH.test(route.path)) {
    throw new Error(
      `Route ${route.method} ${route.path}: the tenant must come from the credential, not the path`,
    );
  }
  return route;
}

interface CompiledRoute {
  route: RouteDefinition;
  pattern: RegExp;
  names: string[];
}

function compile(route: RouteDefinition): CompiledRoute {
  const names: string[] = [];
  const source = route.path
    .split('/')
    .map((segment) => {
      if (segment.startsWith(':')) {
        names.push(segment.slice(1));
        return '([^/]+)';
      }
      return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return { route, pattern: new RegExp(`^${source}$`), names };
}

const COOKIE_AUTH: AuthMode[] = ['session', 'tenant', 'platform'];
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function json(
  status: number,
  body: unknown,
  requestId: string,
  setCookie: string[] = [],
  extraHeaders: Readonly<Record<string, string>> = {},
): Response {
  const headers = new Headers({
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-request-id': requestId,
  });
  for (const c of setCookie) headers.append('set-cookie', c);
  for (const [name, value] of Object.entries(extraHeaders)) headers.set(name, value);
  if (status === 204) {
    headers.delete('content-type');
    return new Response(null, { status, headers });
  }
  return new Response(
    JSON.stringify(body, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
    { status, headers },
  );
}

function errorResponse(error: HttpError, requestId: string): Response {
  const body: ErrorEnvelope & Record<string, unknown> = {
    ...(error.extra ?? {}),
    error: { code: error.code, message: error.message, request_id: requestId },
  };
  return json(
    error.status,
    body,
    requestId,
    [],
    error.retryAfter === undefined ? {} : { 'retry-after': String(error.retryAfter) },
  );
}

/**
 * Maps a refused authorisation decision to its HTTP error. A plan that lacks the module is
 * `entitlement_required` (403); a lapsed subscription is `subscription_expired` (402).
 */
export function decisionError(reason: Extract<Decision, { allowed: false }>['reason']): HttpError {
  switch (reason) {
    case 'module_not_entitled':
      return forbidden('entitlement_required', 'Your plan does not include this module');
    case 'subscription_expired':
      return new HttpError(
        402,
        'subscription_expired',
        'Your subscription has expired: existing data stays readable, but changes are paused',
      );
    default:
      return forbidden(reason);
  }
}

export interface Router {
  handle(request: Request): Promise<Response>;
}

/**
 * Refuses a table that declares one method and path twice, which would make the second route
 * unreachable (or a second route silently win). The one allowed pair is exactly one site_key and one
 * api_key route (the browser SDK and the server variant of /consent/events and /consent/withdraw).
 * Parameter names do not matter: `/a/:id` and `/a/:name` are the same route.
 */
export function assertNoDuplicateRoutes(routes: readonly RouteDefinition[]): void {
  const seen = new Map<string, AuthMode[]>();
  for (const route of routes) {
    const key = `${route.method} ${route.path.replace(/:[^/]+/g, ':')}`;
    seen.set(key, [...(seen.get(key) ?? []), route.auth]);
  }
  for (const [key, modes] of seen) {
    if (modes.length === 1) continue;
    const pair = modes.length === 2 && modes.includes('site_key') && modes.includes('api_key');
    if (!pair) throw new Error(`Duplicate route ${key} (${modes.join(', ')})`);
  }
}

export function createRouter(deps: ResolverDeps, routes: readonly RouteDefinition[]): Router {
  assertNoDuplicateRoutes(routes);
  const compiled = routes.map(compile);
  const appOrigin = new URL(deps.env.APP_BASE_URL).origin;

  async function dispatch(
    request: Request,
    requestId: string,
    cors: CorsState,
    meta: { route: string | null },
  ): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api/auth' || url.pathname.startsWith('/api/auth/')) {
      return deps.auth.handler(request);
    }

    // CORS preflight: only the public SDK routes answer it (see cors.ts); anything else falls through
    // to the 404/405 below and gets no CORS headers.
    if (request.method === 'OPTIONS') {
      const sdk = compiled.filter(
        (c) => c.route.auth === 'site_key' && c.pattern.test(url.pathname),
      );
      if (sdk.length > 0) {
        cors.vary = true;
        return answerPreflight(
          request,
          sdk.map((c) => c.route.method),
          requestId,
        );
      }
    }

    const matches: { c: CompiledRoute; values: string[] }[] = [];
    let pathMatched = false;
    for (const c of compiled) {
      const m = c.pattern.exec(url.pathname);
      if (!m) continue;
      pathMatched = true;
      if (c.route.method === request.method) matches.push({ c, values: m.slice(1) });
    }
    // One method+path may be declared twice, once as a site_key route (browser SDK, gets CORS) and
    // once as an api_key route (server). X-Site-Key picks the SDK variant; otherwise the first other one.
    const wantsSite = request.headers.has('x-site-key');
    const match =
      matches.find((x) => (x.c.route.auth === 'site_key') === wantsSite) ?? matches[0] ?? null;
    if (!match) {
      return pathMatched
        ? errorResponse(new HttpError(405, 'method_not_allowed', 'Method not allowed'), requestId)
        : errorResponse(notFound(), requestId);
    }
    const { route, names } = match.c;
    meta.route = route.path;
    cors.vary = route.auth === 'site_key';
    const params = Object.freeze(
      Object.fromEntries(names.map((n, i) => [n, decodeURIComponent(match!.values[i] ?? '')])),
    );

    // CSRF: cookie-authenticated state changes must come from our own origin.
    if (COOKIE_AUTH.includes(route.auth) && !SAFE_METHODS.has(request.method)) {
      if (request.headers.get('origin') !== appOrigin)
        throw forbidden('invalid_origin', 'Cross-site request refused');
    }

    let body: unknown = undefined;
    if (route.body) {
      let raw: unknown;
      try {
        raw = await request.json();
      } catch {
        throw new HttpError(400, 'invalid_body', 'Request body must be JSON');
      }
      const parsed = route.body.safeParse(raw);
      if (!parsed.success)
        throw new HttpError(400, 'invalid_body', 'Request body failed validation');
      body = parsed.data;
    }

    let setCookie: string[] = [];
    let result: JsonResult;
    const call = <C>(ctx: C) =>
      (route.handler as (a: HandlerArgs<C, unknown>) => Promise<JsonResult>)({
        ctx,
        params,
        body,
        query: url.searchParams,
        request,
      });

    switch (route.auth) {
      case 'public':
        result = await call<PublicRequestContext>({ kind: 'public', requestId });
        break;
      case 'session':
      case 'tenant':
      case 'platform': {
        const resolved = await resolveSession(deps, request);
        if (!resolved) throw unauthenticated();
        setCookie = resolved.setCookie;
        if (route.auth === 'session') {
          result = await call<SessionRequestContext>({
            kind: 'session',
            requestId,
            session: resolved.session,
          });
        } else if (route.auth === 'tenant') {
          const ctx = await resolveTenantContext(deps, resolved.session, request, requestId);
          let auditId: string | null = null;
          let pathNamesAudit = false;
          if (route.auditScoped && ctx.role === 'AUDITOR') {
            const scoped = ctx.scopes.filter((s) => s.type === 'AUDIT').map((s) => s.value);
            // With no engagement at all the answer stays 403, whatever the path names.
            pathNamesAudit = route.auditIdParam !== undefined && scoped.length > 0;
            auditId = pathNamesAudit
              ? (params[route.auditIdParam!] ?? '').toLowerCase()
              : (scoped[0] ?? null);
          }
          const decision = can(
            ctx,
            route.permission.action,
            resourceOf(route.permission, route.objectScoped ? ctx.userId : null, auditId),
          );
          if (!decision.allowed) {
            // An audit outside the auditor's scope does not exist as far as they can tell.
            if (pathNamesAudit && decision.reason === 'out_of_scope') throw notFound();
            throw decisionError(decision.reason);
          }
          await recordSupportUse(ctx, request.method, route.path);
          result = await call(ctx);
        } else {
          const ctx = await resolvePlatformContext(deps, resolved.session, request, requestId);
          const decision = canPlatform(ctx, route.platformPermission);
          if (!decision.allowed) throw forbidden(decision.reason);
          result = await call(ctx);
        }
        break;
      }
      case 'api_key': {
        const ctx = await resolveApiKeyContext(deps, request, requestId);
        const decision = can(ctx, route.permission.action, resourceOf(route.permission));
        if (!decision.allowed) throw decisionError(decision.reason);
        result = await call(ctx);
        break;
      }
      case 'site_key': {
        const ctx = await resolveSiteKeyContext(deps, request, requestId);
        // The Origin was just verified against this site key's application: only now may it be echoed.
        cors.allowOrigin = ctx.origin;
        const decision = can(ctx, route.permission.action, resourceOf(route.permission));
        if (!decision.allowed) throw decisionError(decision.reason);
        result = await call(ctx);
        break;
      }
    }
    return json(result.status ?? 200, result.body, requestId, setCookie, result.headers);
  }

  return {
    async handle(request: Request): Promise<Response> {
      const requestId = randomUUID();
      const startedAt = performance.now();
      const meta: { route: string | null } = { route: null };
      const cors: CorsState = { vary: false, allowOrigin: null };
      // One structured line per request: method, the matched route TEMPLATE (never the raw path or
      // query, which can carry ids and tokens), status, duration and the request id. No headers, no body.
      const finish = (response: Response, failure?: unknown): Response => {
        const path = new URL(request.url).pathname;
        const route = meta.route ?? (path.startsWith('/api/auth/') ? '/api/auth/*' : null);
        logger[response.status >= 500 ? 'error' : 'info']('http_request', {
          request_id: requestId,
          method: request.method,
          route,
          status: response.status,
          duration_ms: Math.round(performance.now() - startedAt),
          ...(failure === undefined ? {} : errorFields(failure)),
        });
        return response;
      };
      try {
        return finish(applyCors(await dispatch(request, requestId, cors, meta), cors));
      } catch (error) {
        if (error instanceof HttpError) {
          return finish(applyCors(errorResponse(error, requestId), cors));
        }
        // Class and machine code only: messages can contain query values.
        return finish(
          applyCors(
            errorResponse(new HttpError(500, 'internal_error', 'Internal error'), requestId),
            cors,
          ),
          error,
        );
      }
    },
  };
}
