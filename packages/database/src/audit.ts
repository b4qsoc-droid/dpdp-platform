/**
 * Audit writers. audit_events and platform_audit_events are hash-chained by database
 * triggers and append-only, so anything written here can never be erased without breaking
 * the chain. They must therefore hold only IDs, pseudonymous hashes, enum values and counts:
 * never names, emails, phone numbers, free text or document content.
 *
 * The metadata guard below enforces the shape (flat, identifier-like strings only) and
 * rejects obvious personal data patterns. It is a backstop, not a guarantee: callers own
 * the rule.
 */
import {
  assertPlatformContext,
  assertTenantContext,
  isUuid,
  type PlatformContext,
  type TenantContext,
} from './context.js';
import type { PlatformDb, TenantDb } from './scoped.js';

export type AuditMetadataValue = string | number | boolean | null;
export type AuditMetadata = Readonly<Record<string, AuditMetadataValue>>;

export interface AuditEventInput {
  /** Dotted verb, e.g. "membership.revoked". */
  action: string;
  targetType?: string;
  targetId?: string;
  metadata?: AuditMetadata;
}

export class AuditMetadataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuditMetadataError';
  }
}

const ACTION = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const TARGET_TYPE = /^[a-z][a-z0-9_]{0,63}$/;
const KEY = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;
/** Identifier-like: enum values, UUIDs, version labels, ISO timestamps. No spaces, no '@'. */
const SAFE_STRING = /^[A-Za-z0-9_.:\-/]{0,128}$/;
const LONG_DIGITS = /\d{7,}/;
const MAX_KEYS = 24;

export function assertSafeAuditMetadata(metadata: unknown): asserts metadata is AuditMetadata {
  if (metadata === undefined) return;
  if (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata)) {
    throw new AuditMetadataError('metadata must be a flat object');
  }
  if (
    Object.getPrototypeOf(metadata) !== Object.prototype &&
    Object.getPrototypeOf(metadata) !== null
  ) {
    throw new AuditMetadataError('metadata must be a plain object');
  }
  const entries = Object.entries(metadata);
  if (entries.length > MAX_KEYS)
    throw new AuditMetadataError(`metadata has more than ${MAX_KEYS} keys`);
  for (const [key, value] of entries) {
    if (!KEY.test(key)) throw new AuditMetadataError(`metadata key "${key}" is not an identifier`);
    if (value === null || typeof value === 'boolean') continue;
    if (typeof value === 'number') {
      if (!Number.isFinite(value) || Math.abs(value) >= 1_000_000) {
        throw new AuditMetadataError(
          `metadata.${key}: numbers must be finite and below 1,000,000 (counts, versions)`,
        );
      }
      continue;
    }
    if (typeof value === 'string') {
      if (!SAFE_STRING.test(value)) {
        throw new AuditMetadataError(
          `metadata.${key}: only identifier-like strings are allowed (no spaces, '@' or free text)`,
        );
      }
      if (!isUuid(value) && LONG_DIGITS.test(value)) {
        throw new AuditMetadataError(
          `metadata.${key}: long digit sequences are not allowed (possible phone/ID number)`,
        );
      }
      continue;
    }
    throw new AuditMetadataError(`metadata.${key}: nested values are not allowed`);
  }
}

function validateCommon(input: AuditEventInput): void {
  if (!ACTION.test(input.action))
    throw new AuditMetadataError('action must be a dotted lower-case verb');
  if (input.targetType !== undefined && !TARGET_TYPE.test(input.targetType)) {
    throw new AuditMetadataError('targetType must be a lower-case identifier');
  }
  assertSafeAuditMetadata(input.metadata);
}

/** Appends a tenant audit event inside the caller's withTenant transaction. */
export async function writeAuditEvent(db: TenantDb, ctx: TenantContext, input: AuditEventInput) {
  assertTenantContext(ctx);
  validateCommon(input);
  if (input.targetId !== undefined && !isUuid(input.targetId)) {
    throw new AuditMetadataError('targetId must be a UUID');
  }
  return db.auditEvent.create({
    data: {
      tenantId: ctx.tenantId,
      actorType: ctx.actorType,
      actorId: ctx.actorId,
      action: input.action,
      targetType: input.targetType ?? null,
      targetId: input.targetId ?? null,
      requestId: ctx.requestId,
      ipHash: ctx.ipHash,
      userAgentHash: ctx.userAgentHash,
      metadata: input.metadata ?? {},
    },
    select: { id: true, seq: true, hash: true },
  });
}

/** Appends a platform audit event inside the caller's withPlatform transaction. */
export async function writePlatformAuditEvent(
  db: PlatformDb,
  ctx: PlatformContext,
  input: AuditEventInput & { tenantRef?: string },
) {
  assertPlatformContext(ctx);
  validateCommon(input);
  if (input.targetId !== undefined && !SAFE_STRING.test(input.targetId)) {
    throw new AuditMetadataError('targetId must be an identifier');
  }
  if (input.tenantRef !== undefined && !isUuid(input.tenantRef)) {
    throw new AuditMetadataError('tenantRef must be a UUID');
  }
  return db.platformAuditEvent.create({
    data: {
      actorType: 'PLATFORM_STAFF',
      actorId: ctx.userId,
      action: input.action,
      targetType: input.targetType ?? null,
      targetId: input.targetId ?? null,
      tenantRef: input.tenantRef ?? null,
      requestId: ctx.requestId,
      ipHash: ctx.ipHash,
      metadata: input.metadata ?? {},
    },
    select: { id: true, seq: true, hash: true },
  });
}
