/**
 * Route-local authorisation for POST /consent/withdraw. Site keys hold NO module grant for
 * withdrawal (RBAC gives them notices:read and consent:create only); this helper is the only place
 * that lets a site key withdraw, and only with a verified token bound to the subject.
 *
 * Accepted credentials (anything else is 401/403):
 *  (a) API key with the consent:write scope plus subject_ref;
 *  (b) site key plus a valid, unexpired sdk_token that carries the subject hash (X-Subject-Ref on
 *      GET /sdk/config), for the same application and origin, with a body subject that matches;
 *  (c) the verified privacy-centre portal session (M14), which uses its own route in @dpdp/privacy.
 *
 * Limitation of (b): the page declares the subject, so this prevents mix-ups between users but does
 * not prove identity. (c) is the verified path.
 */
import { can, forbidden, unauthenticated, type HttpError } from '@dpdp/auth';
import type { KeyContext } from './keyed.js';
import { subjectRefHash } from './keyed.js';
import type { LookupHasher } from '@dpdp/crypto';
import { verifySdkToken, type SdkTokenClaims } from './sdk-token.js';

export type WithdrawAuth =
  | { ok: true; refHash: string | null; token: SdkTokenClaims | null }
  | { ok: false; error: HttpError };

const no = (error: HttpError): WithdrawAuth => ({ ok: false, error });

export function canWithdrawConsent(
  hasher: LookupHasher,
  ctx: KeyContext,
  input: { sdkToken?: string | undefined; subjectRef?: string | undefined },
): WithdrawAuth {
  // Tenant status and module entitlement. essentialRights keeps withdrawal open while a tenant is
  // suspended or its subscription lapsed; a closed tenant is still refused.
  const decision =
    ctx.kind === 'api_key'
      ? can(ctx, 'update', { module: 'consent', essentialRights: true }) // needs consent:write
      : can(ctx, 'create', { module: 'consent', essentialRights: true }); // the site-key grant
  if (!decision.allowed) return no(forbidden(decision.reason));

  if (ctx.kind === 'api_key') return { ok: true, refHash: null, token: null };

  const token = input.sdkToken ? verifySdkToken(hasher, input.sdkToken) : null;
  if (!token) return no(unauthenticated('A valid, unexpired sdk_token is required'));
  if (
    token.application_id !== ctx.applicationId ||
    token.tenant_id !== ctx.tenantId ||
    token.origin !== ctx.origin
  ) {
    return no(
      forbidden('sdk_token_mismatch', 'The sdk_token was issued for another site or origin'),
    );
  }
  if (!token.sub) {
    return no(
      forbidden('subject_not_bound', 'Request the sdk config with X-Subject-Ref to withdraw'),
    );
  }
  if (input.subjectRef !== undefined && subjectRefHash(hasher, input.subjectRef) !== token.sub) {
    return no(forbidden('subject_mismatch', 'subject_ref does not match the sdk_token'));
  }
  return { ok: true, refHash: token.sub, token };
}
