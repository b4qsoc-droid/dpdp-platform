import { LookupHasher } from '@dpdp/crypto';
import { Redis } from 'ioredis';
import { createAuth, type Auth } from './auth.js';
import { loadAuthEnv, type AuthEnv } from './env.js';
import { createRouter } from './http.js';
import { SmtpMailer, type Mailer } from './mailer.js';
import { RedisRateLimiter } from './rate-limit.js';
import { createRoutes } from './routes.js';

export interface AuthServer {
  auth: Auth;
  env: AuthEnv;
  /** Handles /api/auth/* (Better Auth) and the /api/v1 routes. */
  handle(request: Request): Promise<Response>;
  close(): Promise<void>;
}

export interface AuthServerOptions {
  env?: AuthEnv;
  mailer?: Mailer;
  redis?: Redis;
}

export function createAuthServer(options: AuthServerOptions = {}): AuthServer {
  const env = options.env ?? loadAuthEnv();
  const redis = options.redis ?? new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2 });
  const mailer = options.mailer ?? new SmtpMailer(env);
  const hasher = LookupHasher.fromEnv({ LOOKUP_HMAC_KEY: env.LOOKUP_HMAC_KEY });
  const limiter = new RedisRateLimiter(redis);
  const auth = createAuth({ env, mailer, limiter, hasher });
  const router = createRouter({ auth, env, hasher }, createRoutes(auth));
  return {
    auth,
    env,
    handle: (request) => router.handle(request),
    async close() {
      if (!options.redis) await redis.quit();
      if (!options.mailer && mailer instanceof SmtpMailer) mailer.close();
    },
  };
}
