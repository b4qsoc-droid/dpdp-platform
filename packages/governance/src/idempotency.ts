/**
 * Idempotency-Key support for create endpoints (docs/openapi.yaml, components.parameters).
 * Runs inside the caller's withTenant() transaction, so the stored response and the write commit
 * together: a retry with the same key and body returns the first result, never a second write.
 * The same key with a different body is a 409.
 *
 * NOTE for D1: this belongs in a shared package once more than one domain needs it.
 */
import { createHash } from 'node:crypto';
import type { TenantContext, TenantDb } from '@dpdp/database';
import { GovernanceError, prismaCode } from './errors.js';

export const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,128}$/;
const TTL_MS = 24 * 60 * 60 * 1000;

export interface StoredResponse {
  status: number;
  body: unknown;
}

export async function withIdempotency(
  db: TenantDb,
  ctx: TenantContext,
  args: { scope: string; key: string; body: unknown },
  run: () => Promise<StoredResponse>,
  now: Date = new Date(),
): Promise<StoredResponse> {
  const requestHash = createHash('sha256')
    .update(JSON.stringify(args.body ?? null))
    .digest('hex');

  // Expired keys are reusable: drop this tenant's expired row for the key first.
  await db.idempotencyRecord.deleteMany({
    where: { scope: args.scope, key: args.key, expiresAt: { lt: now } },
  });
  const existing = await db.idempotencyRecord.findFirst({
    where: { scope: args.scope, key: args.key },
    select: { requestHash: true, responseStatus: true, responseBody: true },
  });
  if (existing) {
    if (existing.requestHash !== requestHash) {
      throw new GovernanceError(
        'idempotency_key_reused',
        'This Idempotency-Key was already used with a different request',
      );
    }
    return { status: existing.responseStatus, body: existing.responseBody };
  }

  const result = await run();
  try {
    await db.idempotencyRecord.create({
      data: {
        tenantId: ctx.tenantId,
        scope: args.scope,
        key: args.key,
        requestHash,
        responseStatus: result.status,
        responseBody: result.body as object,
        expiresAt: new Date(now.getTime() + TTL_MS),
      },
    });
  } catch (error) {
    // A concurrent request with the same key committed first. This one rolls back.
    if (prismaCode(error) === 'P2002') {
      throw new GovernanceError('conflict', 'A request with this Idempotency-Key is in progress');
    }
    throw error;
  }
  return result;
}
