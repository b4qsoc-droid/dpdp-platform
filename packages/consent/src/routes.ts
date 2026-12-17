import { LookupHasher } from '@dpdp/crypto';
import type { RouteDefinition } from '@dpdp/auth';
import { applicationRoutes } from './applications.js';
import { DnsTxtDomainVerifier, type DomainVerifier } from './domain-verifier.js';
import { noticeRoutes } from './notices.js';
import { purposeRoutes } from './purposes.js';

export interface ConsentRoutesOptions {
  /** HMAC for API-key secrets. Defaults to LookupHasher.fromEnv() (LOOKUP_HMAC_KEY). */
  hasher?: LookupHasher;
  /** Domain proof check. Defaults to DNS TXT; HTTP_FILE is not implemented. */
  verifier?: DomainVerifier;
}

/**
 * M07 Applications and keys, M08 Purposes, M09 Notices. Mount next to createRoutes() from
 * @dpdp/auth. Every route is session + tenant authorised; none reads a tenant id from input.
 */
export function createConsentRoutes(options: ConsentRoutesOptions = {}): RouteDefinition[] {
  return [
    ...applicationRoutes({
      hasher: options.hasher ?? LookupHasher.fromEnv(),
      verifier: options.verifier ?? new DnsTxtDomainVerifier(),
    }),
    ...purposeRoutes(),
    ...noticeRoutes(),
  ];
}
