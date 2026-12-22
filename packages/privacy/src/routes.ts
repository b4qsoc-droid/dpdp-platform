import { RedisRateLimiter, type Mailer, type RouteDefinition } from '@dpdp/auth';
import { EnvelopeCipher, LocalKeyProvider, LookupHasher } from '@dpdp/crypto';
import type { Redis } from 'ioredis';
import { centreRoutes } from './centre.js';
import { meRoutes } from './me.js';
import { grievancePortalRoutes, grievanceStaffRoutes } from './grievances.js';
import { readRoutes } from './read.js';
import { settingsRoutes } from './settings.js';
import { rightsPortalRoutes } from './rights-portal.js';
import { rightsStaffRoutes } from './rights-staff.js';
import { verifyRoutes } from './verify.js';

export interface PrivacyRoutesOptions {
  /** HMAC for subject references, IP hashes and portal sessions. Defaults to LookupHasher.fromEnv(). */
  hasher?: LookupHasher;
  /** Sends the one-time code (SmtpMailer, Mailpit locally). */
  mailer: Mailer;
  /** The app's shared Redis, used for rate limits. */
  redis: Redis;
  /** Encrypts request details, contacts and responses. Defaults to the local key provider from env. */
  cipher?: EnvelopeCipher;
}

/** M14 Privacy centre and Data Principal identity. Mount next to createRoutes() from @dpdp/auth. */
export function createPrivacyRoutes(options: PrivacyRoutesOptions): RouteDefinition[] {
  let cipher = options.cipher;
  const runtime = {
    hasher: options.hasher ?? LookupHasher.fromEnv(),
    limiter: new RedisRateLimiter(options.redis),
    mailer: options.mailer,
    cipher: () => (cipher ??= new EnvelopeCipher(LocalKeyProvider.fromEnv())),
  };
  return [
    ...centreRoutes(runtime.cipher),
    ...settingsRoutes(runtime.cipher),
    ...readRoutes(runtime),
    ...verifyRoutes(runtime),
    ...meRoutes(runtime),
    ...rightsPortalRoutes(runtime),
    ...rightsStaffRoutes(runtime),
    ...grievancePortalRoutes(runtime),
    ...grievanceStaffRoutes(runtime),
  ];
}
