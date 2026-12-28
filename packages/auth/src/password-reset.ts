/**
 * Audit trail for a completed password reset (Better Auth `onPasswordReset`, auth.ts).
 *
 * Better Auth has already checked the token, set the new password, consumed the token and deleted every
 * session of the user (`revokeSessionsOnPasswordReset`) in one transaction before this runs. A user
 * belongs to no tenant of their own, so the event goes into the audit ledger of each workspace where the
 * user has an ACTIVE membership, like the other sign-in events (`session.tenant_selected`): the user's
 * id, never the email address, the password or the token. A user without a membership has no ledger to
 * write to; the structured log line below is the only trace then.
 *
 * A failure here cannot undo the reset (it is committed), so it is logged (ids and error class only) and
 * the reset still answers 200.
 */
import type { LookupHasher } from '@dpdp/crypto';
import { withTenant, withUser, writeAuditEvent } from '@dpdp/database';
import { mintTenantContext, mintUserContext } from '@dpdp/database/internal';
import { logger } from './log.js';
import { requestHashes } from './resolve.js';

export const PASSWORD_RESET_AUDIT_ACTION = 'user.password_reset';

export async function recordPasswordReset(
  userId: string,
  request: Request | undefined,
  hasher: LookupHasher,
): Promise<void> {
  try {
    const tenantIds = await withUser(mintUserContext(userId), async (db) =>
      (
        await db.membership.findMany({
          where: { userId, status: 'ACTIVE' },
          select: { tenantId: true },
          orderBy: { tenantId: 'asc' },
        })
      ).map((m) => m.tenantId),
    );
    const hashes = request ? requestHashes(request, hasher) : { ipHash: null, userAgentHash: null };
    for (const tenantId of tenantIds) {
      const ctx = mintTenantContext({
        tenantId,
        userId,
        actorType: 'USER',
        actorId: userId,
        // The reset token is a Better Auth credential like the session cookie; the tenant comes from the
        // user's own memberships, never from the request.
        source: 'session',
        requestId: null,
        ...hashes,
      });
      await withTenant(ctx, (db) =>
        writeAuditEvent(db, ctx, {
          action: PASSWORD_RESET_AUDIT_ACTION,
          targetType: 'user',
          targetId: userId,
          metadata: { sessionsRevoked: true },
        }),
      );
    }
    logger.info('password_reset_completed', {
      user_id: userId,
      audited_workspaces: tenantIds.length,
    });
  } catch (error) {
    logger.failure('password_reset_audit_failed', error, { user_id: userId });
  }
}
