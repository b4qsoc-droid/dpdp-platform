import { RedisRateLimiter } from '@dpdp/auth';
import type { RouteDefinition } from '@dpdp/auth';
import { EnvelopeCipher, LocalKeyProvider, LookupHasher } from '@dpdp/crypto';
import type { Redis } from 'ioredis';
import { applicationRoutes } from './applications.js';
import { captureRoutes } from './capture.js';
import { cookieRoutes } from './cookies.js';
import { DnsTxtDomainVerifier, type DomainVerifier } from './domain-verifier.js';
import { importRoutes } from './imports.js';
import { ledgerRoutes } from './ledger.js';
import { noticeRoutes } from './notices.js';
import { purposeRoutes } from './purposes.js';
import { signingSecretRoutes } from './subject-signing.js';
import { validateRoutes } from './validate.js';

export interface ConsentRoutesOptions {
  /** HMAC for API-key secrets, subject references and SDK tokens. Defaults to LookupHasher.fromEnv() (LOOKUP_HMAC_KEY). */
  hasher?: LookupHasher;
  /** Domain proof check. Defaults to DNS TXT; HTTP_FILE is not implemented. */
  verifier?: DomainVerifier;
  /** Redis for single-use consent nonces and rate limits (the same instance the rest of the app uses). */
  redis: Redis;
  /** Encrypts staged legacy-import rows. Defaults to LocalKeyProvider.fromEnv(), created on first use. */
  cipher?: EnvelopeCipher;
  /** PUBLIC_BASE_URL, for notice_url in GET /sdk/config. Without it notice_url stays null. */
  publicBaseUrl?: string;
}

/**
 * M07 Applications, keys and subject-signing secrets, M08 Purposes, M09 Notices, M10 Consent, M11 Cookie categories. Mount next to createRoutes()
 * from @dpdp/auth. Every route is authorised server-side; none reads a tenant id from input.
 */
export function createConsentRoutes(options: ConsentRoutesOptions): RouteDefinition[] {
  const hasher = options.hasher ?? LookupHasher.fromEnv();
  let cipher = options.cipher;
  const getCipher = () => (cipher ??= new EnvelopeCipher(LocalKeyProvider.fromEnv()));
  const runtime = {
    hasher,
    redis: options.redis,
    limiter: new RedisRateLimiter(options.redis),
    publicBaseUrl: options.publicBaseUrl,
    cipher: getCipher,
  };
  return [
    ...applicationRoutes({ hasher, verifier: options.verifier ?? new DnsTxtDomainVerifier() }),
    ...signingSecretRoutes({ cipher: getCipher }),
    ...purposeRoutes(),
    ...cookieRoutes(),
    ...noticeRoutes(),
    ...captureRoutes(runtime),
    ...validateRoutes(runtime),
    ...importRoutes({
      hasher,
      cipher: getCipher,
    }),
    ...ledgerRoutes({ hasher }),
  ];
}
