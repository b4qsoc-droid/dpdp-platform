/**
 * Route-local authorisation for POST /consent/withdraw. Site keys hold NO module grant for
 * withdrawal (RBAC gives them notices:read and consent:create only); this helper and the subject token
 * check in capture.ts are the only things that let a site key withdraw.
 *
 * Accepted credentials (anything else is 401/403):
 *  (a) API key with the consent:write scope plus subject_ref;
 *  (b) site key plus BOTH a valid, unexpired sdk_token (binds the request to the application, tenant and
 *      origin) AND an X-Subject-Token signed by the client's own backend (subject-token.ts), which is what
 *      identifies the subject. The sdk_token alone, even bound to a subject through X-Subject-Ref, no
 *      longer authorises anything: the page declares that subject, so it proved nothing;
 *  (c) the verified privacy-centre portal session (M14), which uses its own route in @dpdp/privacy.
 */
import { can, forbidden, unauthenticated, type HttpError } from '@dpdp/auth';
import type { KeyContext } from './keyed.js';
import type { LookupHasher } from '@dpdp/crypto';
import { verifySdkToken, type SdkTokenClaims } from './sdk-token.js';

export type WithdrawAuth =
  { ok: true; token: SdkTokenClaims | null } | { ok: false; error: HttpError };

const no = (error: HttpError): WithdrawAuth => ({ ok: false, error });

export function canWithdrawConsent(
  hasher: LookupHasher,
  ctx: KeyContext,
  input: { sdkToken?: string | undefined },
): WithdrawAuth {
  // Tenant status and module entitlement. essentialRights keeps withdrawal open while a tenant is
  // suspended or its subscription lapsed; a closed tenant is still refused.
  const decision =
    ctx.kind === 'api_key'
      ? can(ctx, 'update', { module: 'consent', essentialRights: true }) // needs consent:write
      : can(ctx, 'create', { module: 'consent', essentialRights: true }); // the site-key grant
  if (!decision.allowed) return no(forbidden(decision.reason));

  if (ctx.kind === 'api_key') return { ok: true, token: null };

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
  return { ok: true, token };
}
