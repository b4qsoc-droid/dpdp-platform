/**
 * In-process server for privacy-centre tests: real Better Auth (for the admin routes), Postgres and
 * Redis. The privacy routes get a capturing Mailer so the one-time code can be read by the test; the
 * consent routes are mounted only so /processing/validate can show a withdrawal taking effect.
 */
import { createConsentRoutes } from '@dpdp/consent';
import {
  RedisRateLimiter,
  SmtpMailer,
  createAuth,
  createRouter,
  createRoutes,
  loadAuthEnv,
  seedDefaultControls,
  type AuthServer,
  type MailMessage,
  type Mailer,
} from '@dpdp/auth';
import { LookupHasher } from '@dpdp/crypto';
import { Redis } from 'ioredis';
import { inject } from 'vitest';
import { createPrivacyRoutes } from '../../src/index.js';

export class CaptureMailer implements Mailer {
  readonly sent: MailMessage[] = [];
  async send(message: MailMessage) {
    this.sent.push(message);
  }
  last(to: string): MailMessage | undefined {
    return [...this.sent].reverse().find((m) => m.to === to);
  }
}

export function createPrivacyTestServer(capture: CaptureMailer): AuthServer {
  const env = loadAuthEnv({ ...process.env, NODE_ENV: 'test', REDIS_URL: inject('redisUrl') });
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2 });
  const mailer = new SmtpMailer(env);
  const hasher = LookupHasher.fromEnv({ LOOKUP_HMAC_KEY: env.LOOKUP_HMAC_KEY });
  const limiter = new RedisRateLimiter(redis);
  const auth = createAuth({ env, mailer, limiter, hasher });
  const routes = [
    ...createRoutes(auth, { env, mailer, hasher, limiter, seedDefaultControls }),
    ...createConsentRoutes({ hasher, redis, publicBaseUrl: 'https://privacy.example.test' }),
    ...createPrivacyRoutes({ hasher, mailer: capture, redis }),
  ];
  const router = createRouter({ auth, env, hasher }, routes);
  return {
    auth,
    env,
    routes,
    handle: (request) => router.handle(request),
    // Readiness is not exercised by package tests.
    ready: async () => ({ status: 'ok', checks: {} }) as never,
    async close() {
      await redis.quit();
      mailer.close();
    },
  };
}
