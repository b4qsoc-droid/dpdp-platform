import { LookupHasher } from '@dpdp/crypto';
import { Redis } from 'ioredis';
import { createAuth, type Auth } from './auth.js';
import { loadAuthEnv, type AuthEnv } from './env.js';
import { seedDefaultControls, type SeedDefaultControls } from './default-controls.js';
import { createRouter, type RouteDefinition } from './http.js';
import { SmtpMailer, type Mailer } from './mailer.js';
import { RedisRateLimiter } from './rate-limit.js';
import { createRoutes } from './routes.js';

export interface AuthServer {
  auth: Auth;
  env: AuthEnv;
  /** The /api/v1 route table (the contract test compares it with docs/openapi.yaml). */
  routes: readonly RouteDefinition[];
  /** Handles /api/auth/* (Better Auth) and the /api/v1 routes. */
  handle(request: Request): Promise<Response>;
  close(): Promise<void>;
}

export interface AuthServerOptions {
  env?: AuthEnv;
  mailer?: Mailer;
  redis?: Redis;
  /**
   * Replaces the default-controls hook that runs inside workspace provisioning. The default creates
   * nothing; the compliance module supplies the real one once the GRC catalogue is approved.
   */
  seedDefaultControls?: SeedDefaultControls;
}

export function createAuthServer(options: AuthServerOptions = {}): AuthServer {
  const env = options.env ?? loadAuthEnv();
  const redis = options.redis ?? new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2 });
  const mailer = options.mailer ?? new SmtpMailer(env);
  const hasher = LookupHasher.fromEnv({ LOOKUP_HMAC_KEY: env.LOOKUP_HMAC_KEY });
  const limiter = new RedisRateLimiter(redis);
  const auth = createAuth({ env, mailer, limiter, hasher });
  const routes = createRoutes(auth, {
    env,
    mailer,
    hasher,
    limiter,
    seedDefaultControls: options.seedDefaultControls ?? seedDefaultControls,
  });
  const router = createRouter({ auth, env, hasher }, routes);
  return {
    auth,
    env,
    routes,
    handle: (request) => router.handle(request),
    async close() {
      if (!options.redis) await redis.quit();
      if (!options.mailer && mailer instanceof SmtpMailer) mailer.close();
    },
  };
}
