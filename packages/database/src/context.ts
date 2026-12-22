/**
 * Execution contexts. A context can only be created ("minted") by trusted server code
 * (packages/auth resolvers, the job helper), never from request input. Minted contexts are
 * frozen and registered; any other object (for example a plain `{ tenantId }` literal) is
 * rejected by withTenant().
 */
import type { ActorType, PlatformRole } from './generated/prisma/enums.js';

/** Where the tenant was derived from. Never "body", "path" or "query". */
export type ContextSource = 'session' | 'api_key' | 'site_key' | 'privacy_centre' | 'job';

export interface TenantContext {
  readonly kind: 'tenant';
  readonly tenantId: string;
  /** Set for user sessions; null for API keys, site keys and jobs. */
  readonly userId: string | null;
  readonly actorType: ActorType;
  readonly actorId: string | null;
  readonly source: ContextSource;
  readonly requestId: string | null;
  /** Pseudonymous HMACs for audit rows. Never raw IP or user agent. */
  readonly ipHash: string | null;
  readonly userAgentHash: string | null;
}

export interface UserContext {
  readonly kind: 'user';
  readonly userId: string;
}

export interface PlatformContext {
  readonly kind: 'platform';
  readonly userId: string;
  readonly staffId: string;
  readonly role: PlatformRole;
  readonly requestId: string | null;
  readonly ipHash: string | null;
}

export class TenantContextError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TenantContextError';
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

const minted = new WeakSet<object>();

function requireUuid(value: unknown, field: string): void {
  if (!isUuid(value)) throw new TenantContextError(`${field} must be a UUID`);
}

function requireNullableUuid(value: unknown, field: string): void {
  if (value !== null) requireUuid(value, field);
}

export function mintTenantContext(input: Omit<TenantContext, 'kind'>): TenantContext {
  requireUuid(input.tenantId, 'tenantId');
  requireNullableUuid(input.userId, 'userId');
  requireNullableUuid(input.actorId, 'actorId');
  const ctx: TenantContext = Object.freeze({
    kind: 'tenant',
    tenantId: input.tenantId.toLowerCase(),
    userId: input.userId,
    actorType: input.actorType,
    actorId: input.actorId,
    source: input.source,
    requestId: input.requestId,
    ipHash: input.ipHash,
    userAgentHash: input.userAgentHash,
  });
  minted.add(ctx);
  return ctx;
}

export function mintUserContext(userId: string): UserContext {
  requireUuid(userId, 'userId');
  const ctx: UserContext = Object.freeze({ kind: 'user', userId });
  minted.add(ctx);
  return ctx;
}

export function mintPlatformContext(input: Omit<PlatformContext, 'kind'>): PlatformContext {
  requireUuid(input.userId, 'userId');
  requireUuid(input.staffId, 'staffId');
  const ctx: PlatformContext = Object.freeze({ kind: 'platform', ...input });
  minted.add(ctx);
  return ctx;
}

export function assertTenantContext(ctx: unknown): asserts ctx is TenantContext {
  if (!isMinted(ctx) || (ctx as { kind?: unknown }).kind !== 'tenant') {
    throw new TenantContextError(
      'A minted tenant context is required (tenant comes from session, API key, site key or job only)',
    );
  }
}

export function assertUserContext(ctx: unknown): asserts ctx is UserContext {
  if (!isMinted(ctx) || (ctx as { kind?: unknown }).kind !== 'user') {
    throw new TenantContextError('A minted user context is required');
  }
}

export function assertPlatformContext(ctx: unknown): asserts ctx is PlatformContext {
  if (!isMinted(ctx) || (ctx as { kind?: unknown }).kind !== 'platform') {
    throw new TenantContextError('A minted platform context is required');
  }
}

function isMinted(ctx: unknown): boolean {
  return typeof ctx === 'object' && ctx !== null && minted.has(ctx);
}
