/**
 * Shared plumbing for the key-authenticated consent routes (M10): one route that accepts either a
 * site key (browser SDK) or a server API key, rate limiting, single-use nonces and subject hashing.
 * The tenant always comes from the credential, never from the request.
 */
import { createHash } from 'node:crypto';
import {
  HttpError,
  can,
  defineRoute,
  forbidden,
  resolveApiKeyContext,
  resolveSiteKeyContext,
  type ApiKeyRequestContext,
  type Permission,
  type RateLimitRule,
  type RedisRateLimiter,
  type ResolverDeps,
  type RouteDefinition,
  type SiteKeyRequestContext,
} from '@dpdp/auth';
import type { LookupHasher } from '@dpdp/crypto';
import type { TenantDb } from '@dpdp/database';
import type { Redis } from 'ioredis';
import type { z } from 'zod';
import { IDEMPOTENCY_KEY_PATTERN } from './idempotency.js';
import { canonicalJson } from './util.js';

export type KeyContext = SiteKeyRequestContext | ApiKeyRequestContext;

/** Subjects recorded through the API and SDK. Legacy CSV rows name their own ref_type. */
export const DEFAULT_REF_TYPE = 'CLIENT_REF';

export interface ConsentRuntime {
  hasher: LookupHasher;
  redis: Redis;
  limiter: RedisRateLimiter;
  /** Public origin of the app (PUBLIC_BASE_URL). Enables notice_url once a privacy centre is published. */
  publicBaseUrl?: string | undefined;
}

/** subjects.ref_hash: HMAC(LOOKUP_HMAC_KEY, refType ":" client reference). The raw value is never stored. */
export function subjectRefHash(hasher: LookupHasher, ref: string, refType = DEFAULT_REF_TYPE) {
  return hasher.hash('subject_ref', `${refType}:${ref}`);
}

/** Finds or creates the pseudonymous subject. A concurrent insert of the same subject is harmless. */
export async function upsertSubject(
  db: TenantDb,
  tenantId: string,
  refHash: string,
  refType = DEFAULT_REF_TYPE,
) {
  await db.subject.createMany({ data: [{ tenantId, refType, refHash }], skipDuplicates: true });
  return db.subject.findUniqueOrThrow({
    where: { tenantId_refType_refHash: { tenantId, refType, refHash } },
    select: { id: true },
  });
}

export function requireIdempotencyKey(request: Request): string {
  const key = request.headers.get('idempotency-key');
  if (!key || !IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw new HttpError(
      400,
      'invalid_idempotency_key',
      'Idempotency-Key must be 8-128 characters: letters, digits, "-" and "_"',
    );
  }
  return key;
}

/** The application a key context acts for. A server key not bound to an application cannot record consent. */
export function applicationOf(ctx: KeyContext): string {
  if (!ctx.applicationId) {
    throw forbidden('key_not_bound_to_application', 'This API key is not bound to an application');
  }
  return ctx.applicationId;
}

export async function rateLimit(
  { limiter }: ConsentRuntime,
  ctx: KeyContext,
  scope: string,
  rule: RateLimitRule,
): Promise<void> {
  // Per credential (site key = application, server key = key id) and client IP hash.
  const credential = ctx.kind === 'site_key' ? ctx.applicationId : ctx.apiKeyId;
  const result = await limiter.consume(
    `consent:${scope}:${credential}:${ctx.db.ipHash ?? 'unknown'}`,
    rule,
  );
  if (!result.allowed) {
    throw new HttpError(429, 'rate_limited', `Too many requests. Retry in ${result.retryAfter}s`);
  }
}

/**
 * Single-use nonce (docs/events.md): Redis SET NX with a TTL equal to the SDK token lifetime.
 * 'new' = claimed now. 'retry' = same fingerprint seen before (an honest retry). 'conflict' = reused
 * with a different request.
 */
export async function claimNonce(
  redis: Redis,
  key: string,
  fingerprint: string,
  ttlSeconds: number,
): Promise<'new' | 'retry' | 'conflict'> {
  if ((await redis.set(key, fingerprint, 'EX', ttlSeconds, 'NX')) === 'OK') return 'new';
  return (await redis.get(key)) === fingerprint ? 'retry' : 'conflict';
}

export const fingerprint = (value: unknown, idempotencyKey: string) =>
  createHash('sha256')
    .update(`${canonicalJson(value)}\u0000${idempotencyKey}`)
    .digest('hex');

/** Retries once on a unique-constraint race so a concurrent identical request becomes a replay. */
export async function retryOnRace<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code: unknown }).code)
        : null;
    if (code !== 'P2002') throw error;
    return fn();
  }
}

interface KeyRouteInput<S extends z.ZodType> {
  method: 'POST';
  path: string;
  permission: Permission;
  /** Consent withdrawal stays available while a tenant is suspended or offboarding. */
  essentialRights?: boolean;
  /** The handler authorises itself (withdraw: canWithdrawConsent); the router-level can() is skipped. */
  authorizeInHandler?: boolean;
  body: S;
  hasher: LookupHasher;
  handler: (args: {
    ctx: KeyContext;
    body: z.infer<S>;
    request: Request;
  }) => Promise<{ status?: number; body: unknown }>;
}

/**
 * A route callable with EITHER an X-Site-Key (plus verified Origin) OR a server API key.
 * @dpdp/auth's defineRoute has one auth mode per route, so this registers a 'public' route and
 * authenticates inside, with the same resolvers and the same can() check the router uses.
 * The permission is exposed on the route for the OpenAPI contract test.
 * (D1 question: add a native 'site_or_api_key' mode to the router.)
 */
export function defineKeyRoute<S extends z.ZodType>(input: KeyRouteInput<S>): RouteDefinition {
  const deps = { hasher: input.hasher } as unknown as ResolverDeps;
  const route = defineRoute({
    method: input.method,
    path: input.path,
    auth: 'public',
    body: input.body,
    handler: async ({ ctx: base, body, request }) => {
      const hasSite = request.headers.has('x-site-key');
      const hasApi = request.headers.has('authorization') || request.headers.has('x-api-key');
      if (hasSite && hasApi) {
        throw new HttpError(400, 'ambiguous_credentials', 'Send either a site key or an API key');
      }
      const ctx: KeyContext = hasSite
        ? await resolveSiteKeyContext(deps, request, base.requestId)
        : await resolveApiKeyContext(deps, request, base.requestId);
      if (!input.authorizeInHandler) {
        const decision = can(ctx, input.permission.action, {
          module: input.permission.module,
          ...(input.essentialRights ? { essentialRights: true } : {}),
        });
        if (!decision.allowed) throw forbidden(decision.reason);
      }
      return input.handler({ ctx, body: body as z.infer<S>, request });
    },
  });
  return Object.assign(route, { permission: input.permission }) as RouteDefinition;
}
