/**
 * Transaction runners that set the Postgres RLS context. The only way app code reaches the
 * database: they hand out a transaction-scoped client, never the underlying PrismaClient.
 */
import { getClient } from './clients.js';
import {
  TenantContextError,
  assertPlatformContext,
  assertTenantContext,
  assertUserContext,
  isUuid,
  mintTenantContext,
  type PlatformContext,
  type TenantContext,
  type UserContext,
} from './context.js';
import type { Prisma } from './generated/prisma/client.js';

/** Raw "unsafe" string queries are removed: they could override the RLS context. */
type BlockedMethods = '$executeRawUnsafe' | '$queryRawUnsafe';
export type TenantDb = Omit<Prisma.TransactionClient, BlockedMethods>;
export type UserDb = Omit<Prisma.TransactionClient, BlockedMethods>;
export type PlatformDb = Omit<Prisma.TransactionClient, BlockedMethods>;

export interface TransactionOptions {
  /** Defaults to 10 s. */
  timeoutMs?: number;
  isolationLevel?: Prisma.TransactionIsolationLevel;
}

const BLOCKED = new Set<string>(['$executeRawUnsafe', '$queryRawUnsafe']);

function guard(tx: Prisma.TransactionClient): TenantDb {
  return new Proxy(tx, {
    get(target, prop) {
      if (typeof prop === 'string' && BLOCKED.has(prop)) {
        throw new TenantContextError(`${prop} is not available inside a scoped transaction`);
      }
      return Reflect.get(target, prop);
    },
  });
}

function txOptions(options?: TransactionOptions) {
  return {
    maxWait: 5_000,
    timeout: options?.timeoutMs ?? 10_000,
    ...(options?.isolationLevel ? { isolationLevel: options.isolationLevel } : {}),
  };
}

/**
 * Runs `fn` in one transaction on the dpdp_app role with app.tenant_id / app.user_id set
 * transaction-locally (set_config(..., true)), so pooled connections never leak context.
 */
export async function withTenant<T>(
  ctx: TenantContext,
  fn: (db: TenantDb) => Promise<T>,
  options?: TransactionOptions,
): Promise<T> {
  assertTenantContext(ctx);
  return getClient('app').$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${ctx.tenantId}, true), set_config('app.user_id', ${ctx.userId ?? ''}, true)`;
    return fn(guard(tx));
  }, txOptions(options));
}

/**
 * User-only context (no tenant): the user's own memberships, the tenants they are an ACTIVE
 * member of, and their own user row. Used for the tenant switcher and /me.
 */
export async function withUser<T>(
  ctx: UserContext,
  fn: (db: UserDb) => Promise<T>,
  options?: TransactionOptions,
): Promise<T> {
  assertUserContext(ctx);
  return getClient('app').$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', '', true), set_config('app.user_id', ${ctx.userId}, true)`;
    return fn(guard(tx));
  }, txOptions(options));
}

/** Platform operator console (dpdp_platform role). The role has no grants on tenant business data. */
export async function withPlatform<T>(
  ctx: PlatformContext,
  fn: (db: PlatformDb) => Promise<T>,
  options?: TransactionOptions,
): Promise<T> {
  assertPlatformContext(ctx);
  return getClient('platform').$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.user_id', ${ctx.userId}, true)`;
    return fn(guard(tx));
  }, txOptions(options));
}

// ---- Background jobs ---------------------------------------------------------

/** The only tenant-bearing fields a job payload may carry. Build it with tenantJobPayload(). */
export interface TenantJobPayload {
  tenantId: string;
  requestId: string | null;
  /** The user who caused the job, for audit attribution. */
  triggeredBy: string | null;
}

export class TenantJobError extends Error {
  constructor(
    readonly code: 'invalid_payload' | 'tenant_not_found' | 'tenant_closed',
    message: string,
  ) {
    super(message);
    this.name = 'TenantJobError';
  }
}

/**
 * Payload for a job about a tenant the producer learned from a trusted source (a claimed outbox row,
 * the reminder scan), where no request context exists. The tenant id is validated here and again by
 * withTenantJob.
 */
export function systemJobPayload(
  tenantId: string,
  requestId: string | null = null,
): TenantJobPayload {
  if (!isUuid(tenantId)) throw new TenantContextError('tenantId must be a UUID');
  return { tenantId, requestId, triggeredBy: null };
}

/** Builds a job payload from the enqueuing request's context (never from request input). */
export function tenantJobPayload(ctx: TenantContext): TenantJobPayload {
  assertTenantContext(ctx);
  return { tenantId: ctx.tenantId, requestId: ctx.requestId, triggeredBy: ctx.userId };
}

/**
 * Worker entry point: takes tenantId from the job payload, checks the tenant exists and is not
 * CLOSED, then runs `fn` under that tenant's RLS context as a SYSTEM actor.
 */
export async function withTenantJob<T>(
  payload: unknown,
  fn: (db: TenantDb, ctx: TenantContext) => Promise<T>,
  options?: TransactionOptions,
): Promise<T> {
  if (typeof payload !== 'object' || payload === null) {
    throw new TenantJobError('invalid_payload', 'Job payload must be an object');
  }
  const { tenantId, requestId, triggeredBy } = payload as Record<string, unknown>;
  if (!isUuid(tenantId))
    throw new TenantJobError('invalid_payload', 'Job payload tenantId must be a UUID');
  if (requestId != null && (typeof requestId !== 'string' || requestId.length > 128)) {
    throw new TenantJobError('invalid_payload', 'Job payload requestId is invalid');
  }
  if (triggeredBy != null && !isUuid(triggeredBy)) {
    throw new TenantJobError('invalid_payload', 'Job payload triggeredBy must be a UUID');
  }
  const ctx = mintTenantContext({
    tenantId,
    userId: null,
    actorType: 'SYSTEM',
    actorId: null,
    source: 'job',
    requestId: (requestId as string | null | undefined) ?? null,
    ipHash: null,
    userAgentHash: null,
  });
  return withTenant(
    ctx,
    async (db) => {
      const tenant = await db.tenant.findUnique({
        where: { id: ctx.tenantId },
        select: { status: true },
      });
      if (!tenant) throw new TenantJobError('tenant_not_found', 'Tenant not found');
      if (tenant.status === 'CLOSED') throw new TenantJobError('tenant_closed', 'Tenant is closed');
      return fn(db, ctx);
    },
    options,
  );
}
