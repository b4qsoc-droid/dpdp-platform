/**
 * Shared plumbing for the key-authenticated consent routes (M10): one route that accepts either a
 * site key (browser SDK) or a server API key, rate limiting, single-use nonces and subject hashing.
 * The tenant always comes from the credential, never from the request.
 */
import { createHash } from 'node:crypto';
import {
  HttpError,
  defineRoute,
  forbidden,
  type ApiKeyRequestContext,
  type Permission,
  type RateLimitRule,
  type RedisRateLimiter,
  type RouteDefinition,
  type SiteKeyRequestContext,
} from '@dpdp/auth';
import type { EnvelopeCipher, LookupHasher } from '@dpdp/crypto';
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
  /** Decrypts the subject-signing secrets (built on first use). */
  cipher: () => EnvelopeCipher;
  /** Public origin of the app (PUBLIC_BASE_URL). Enables notice_url once a privacy centre is published. */
  publicBaseUrl?: string | undefined;
}

/**
 * The SDK's own anonymous visitor id: 128 random bits in a first-party cookie, so it cannot be guessed.
 * Only a ref of exactly this form may withdraw with the sdk_token alone (no signed subject token).
 */
export const ANONYMOUS_REF = /^anon_[0-9a-f]{32}$/;
export const isAnonymousRef = (ref: string) => ANONYMOUS_REF.test(ref);
/** The anon_ prefix is reserved, so that a known (identified) id can never pass as anonymous. */
export const RESERVED_REF_PREFIX = 'anon_';

/** Refuses a reserved ref. Only a browser (site key) may send the exact anonymous form. */
export function assertRefNotReserved(ref: string, allowAnonymous: boolean): void {
  if (!ref.startsWith(RESERVED_REF_PREFIX)) return;
  if (allowAnonymous && isAnonymousRef(ref)) return;
  throw new HttpError(
    422,
    'reserved_subject_ref',
    'References starting with "anon_" are reserved for anonymous visitors',
  );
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
  /** The server API key's permission (this is what docs/openapi.yaml `x-permission` documents). */
  permission: Permission;
  /**
   * The permission the router checks for a SITE key, when it differs (withdraw: site keys hold no
   * `update consent` grant; canWithdrawConsent in the handler is the real gate). Defaults to `permission`.
   */
  sitePermission?: Permission;
  body: S;
  handler: (args: {
    ctx: KeyContext;
    body: z.infer<S>;
    request: Request;
  }) => Promise<{ status?: number; body: unknown }>;
}

/**
 * A route callable with EITHER an X-Site-Key (plus verified Origin) OR a server API key: two
 * RouteDefinitions with the same method, path and handler. The router picks the site-key one when
 * the request carries X-Site-Key and the API-key one otherwise (see createRouter), so the SDK
 * variant is a normal `site_key` route and gets D1's CORS handling; server callers are unchanged.
 */
export function defineKeyRoute<S extends z.ZodType>(input: KeyRouteInput<S>): RouteDefinition[] {
  const run = async (ctx: KeyContext, body: unknown, request: Request) => {
    // Both credentials at once is a client bug, not a fallback.
    if (request.headers.has('authorization') || request.headers.has('x-api-key')) {
      if (ctx.kind === 'site_key') {
        throw new HttpError(400, 'ambiguous_credentials', 'Send either a site key or an API key');
      }
    }
    return input.handler({ ctx, body: body as z.infer<S>, request });
  };
  return [
    defineRoute({
      method: input.method,
      path: input.path,
      auth: 'site_key',
      permission: input.sitePermission ?? input.permission,
      body: input.body,
      handler: ({ ctx, body, request }) => run(ctx, body, request),
    }),
    defineRoute({
      method: input.method,
      path: input.path,
      auth: 'api_key',
      permission: input.permission,
      body: input.body,
      handler: ({ ctx, body, request }) => run(ctx, body, request),
    }),
  ];
}
