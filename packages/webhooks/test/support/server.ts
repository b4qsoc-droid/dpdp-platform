/**
 * In-process server for webhook API tests: real Better Auth, Postgres (RLS) and Redis, with the
 * webhook routes mounted. DNS is replaced by a table, so no test depends on the network.
 */
import {
  RedisRateLimiter,
  SmtpMailer,
  createAuth,
  createRouter,
  createRoutes,
  loadAuthEnv,
  seedDefaultControls,
  type AuthServer,
} from '@dpdp/auth';
import { LookupHasher } from '@dpdp/crypto';
import { Redis } from 'ioredis';
import { inject } from 'vitest';
import { createWebhookRoutes, type ResolvedAddress, type Resolver } from '../../src/index.js';

/** Host name -> addresses. Anything not listed does not resolve. */
export const DNS: Record<string, ResolvedAddress[]> = {
  'hooks.example.test': [{ address: '8.8.8.8', family: 4 }],
  'other.example.test': [{ address: '8.8.4.4', family: 4 }],
  'internal.example.test': [{ address: '10.1.2.3', family: 4 }],
  'mixed.example.test': [
    { address: '8.8.8.8', family: 4 },
    { address: '169.254.169.254', family: 4 },
  ],
  'v6.example.test': [{ address: '2606:4700:4700::1111', family: 6 }],
  'v6private.example.test': [{ address: 'fd00::1', family: 6 }],
};

export const fakeResolver: Resolver = async (host) => {
  const rows = DNS[host];
  if (!rows) throw new Error('ENOTFOUND');
  return rows;
};

export function createWebhookTestServer(): AuthServer {
  const env = loadAuthEnv({ ...process.env, NODE_ENV: 'test', REDIS_URL: inject('redisUrl') });
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2 });
  const mailer = new SmtpMailer(env);
  const hasher = LookupHasher.fromEnv({ LOOKUP_HMAC_KEY: env.LOOKUP_HMAC_KEY });
  const limiter = new RedisRateLimiter(redis);
  const auth = createAuth({ env, mailer, limiter, hasher });
  const routes = [
    ...createRoutes(auth, { env, mailer, hasher, limiter, seedDefaultControls }),
    ...createWebhookRoutes({ resolver: fakeResolver }),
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
