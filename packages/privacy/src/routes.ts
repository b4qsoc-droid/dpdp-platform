import { RedisRateLimiter, type Mailer, type RouteDefinition } from '@dpdp/auth';
import { LookupHasher } from '@dpdp/crypto';
import type { Redis } from 'ioredis';
import { centreRoutes } from './centre.js';
import { meRoutes } from './me.js';
import { readRoutes } from './read.js';
import { verifyRoutes } from './verify.js';

export interface PrivacyRoutesOptions {
  /** HMAC for subject references, IP hashes and portal sessions. Defaults to LookupHasher.fromEnv(). */
  hasher?: LookupHasher;
  /** Sends the one-time code (SmtpMailer, Mailpit locally). */
  mailer: Mailer;
  /** The app's shared Redis, used for rate limits. */
  redis: Redis;
}

/** M14 Privacy centre and Data Principal identity. Mount next to createRoutes() from @dpdp/auth. */
export function createPrivacyRoutes(options: PrivacyRoutesOptions): RouteDefinition[] {
  const runtime = {
    hasher: options.hasher ?? LookupHasher.fromEnv(),
    limiter: new RedisRateLimiter(options.redis),
    mailer: options.mailer,
  };
  return [
    ...centreRoutes(),
    ...readRoutes(runtime),
    ...verifyRoutes(runtime),
    ...meRoutes(runtime),
  ];
}
