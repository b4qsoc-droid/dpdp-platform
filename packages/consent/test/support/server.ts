/**
 * In-process server for route tests: real Better Auth, Postgres and Redis (as in @dpdp/auth's
 * tests) with the consent routes mounted, plus two test-only routes that authenticate with an API
 * key and a site key so key resolution (revoked, rotated, scopes) can be observed end to end.
 * The browser / Mailpit / TOTP helpers are reused from @dpdp/auth's test support.
 */
import {
  RedisRateLimiter,
  SmtpMailer,
  createAuth,
  createRouter,
  createRoutes,
  defineRoute,
  loadAuthEnv,
  seedDefaultControls,
  type AuthServer,
} from '@dpdp/auth';
import { LookupHasher } from '@dpdp/crypto';
import { Redis } from 'ioredis';
import { inject } from 'vitest';
import {
  MethodNotImplementedError,
  createConsentRoutes,
  type DomainVerifier,
} from '../../src/index.js';

/** Verifier whose "DNS" is a set of hostnames the test marks as proven. */
export class FakeVerifier implements DomainVerifier {
  readonly proven = new Set<string>();
  async check(input: { hostname: string; method: string }) {
    if (input.method !== 'DNS_TXT') throw new MethodNotImplementedError(input.method);
    return this.proven.has(input.hostname);
  }
}

const pingNotices = { action: 'read', module: 'notices' } as const;

export function createConsentTestServer(verifier: DomainVerifier): AuthServer {
  const env = loadAuthEnv({
    ...process.env,
    NODE_ENV: 'test',
    REDIS_URL: inject('redisUrl'),
  });
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2 });
  const mailer = new SmtpMailer(env);
  const hasher = LookupHasher.fromEnv({ LOOKUP_HMAC_KEY: env.LOOKUP_HMAC_KEY });
  const limiter = new RedisRateLimiter(redis);
  const auth = createAuth({ env, mailer, limiter, hasher });
  const routes = [
    ...createRoutes(auth, { env, mailer, hasher, limiter, seedDefaultControls }),
    ...createConsentRoutes({ hasher, verifier, redis }),
    defineRoute({
      method: 'GET',
      path: '/api/v1/test/api-key-ping',
      auth: 'api_key',
      permission: pingNotices,
      handler: async ({ ctx }) => ({ body: { tenant_id: ctx.tenantId, key_id: ctx.apiKeyId } }),
    }),
    defineRoute({
      method: 'GET',
      path: '/api/v1/test/site-key-ping',
      auth: 'site_key',
      permission: pingNotices,
      handler: async ({ ctx }) => ({ body: { application_id: ctx.applicationId } }),
    }),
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
