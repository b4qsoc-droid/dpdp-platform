import { LookupHasher } from '@dpdp/crypto';
import { pingDatabase } from '@dpdp/database';
import { Redis } from 'ioredis';
import { createAuth, type Auth } from './auth.js';
import { loadAuthEnv, type AuthEnv } from './env.js';
import { seedDefaultControls, type SeedDefaultControls } from './default-controls.js';
import { createRouter, type RouteDefinition } from './http.js';
import { SmtpMailer, type Mailer } from './mailer.js';
import { RedisRateLimiter } from './rate-limit.js';
import { createComplianceRoutes } from './compliance-routes.js';
import { createDashboardRoute } from './dashboard-routes.js';
import { checkReadiness, type ReadinessReport } from './health.js';
import { createReportRoutes } from './report-routes.js';
import { createDocumentRoutes } from './document-routes.js';
import { createLanguageRoutes } from './language-routes.js';
import { createEvidenceLinksPort } from '@dpdp/compliance';
import { createS3Storage, loadStorageConfig, type ObjectStorage } from '@dpdp/storage';
import { createRoutes } from './routes.js';
import type { EvidencePort } from '@dpdp/compliance';

export interface AuthServer {
  auth: Auth;
  env: AuthEnv;
  /** The /api/v1 route table (the contract test compares it with docs/openapi.yaml). */
  routes: readonly RouteDefinition[];
  /** Handles /api/auth/* (Better Auth) and the /api/v1 routes. */
  handle(request: Request): Promise<Response>;
  /** Probes the database, Redis and the object store (GET /api/ready). Never throws. */
  ready(): Promise<ReadinessReport>;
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
  /** Where the compliance module asks for accepted evidence. Defaults to the read-only evidence_links adapter. */
  evidencePort?: EvidencePort;
  /**
   * Private object storage for report downloads. Defaults to the S3_* environment, resolved on first
   * use: a server without it still serves everything except report downloads (503 storage_unavailable).
   */
  storage?: ObjectStorage;
  /** Clock for the compliance module (tests). */
  now?: () => Date;
  /**
   * Routes owned by packages that depend on @dpdp/auth (@dpdp/consent, @dpdp/privacy, @dpdp/governance,
   * @dpdp/webhooks) and so cannot be imported here. apps/web passes them in; they share this server's Redis,
   * mailer and hasher. They go through the same router: session, tenant, MFA, entitlement and permission
   * checks apply to them unchanged.
   */
  extraRoutes?: (deps: {
    env: AuthEnv;
    mailer: Mailer;
    hasher: LookupHasher;
    redis: Redis;
  }) => RouteDefinition[];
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
  const evidence = options.evidencePort ?? createEvidenceLinksPort();
  const now = options.now ?? (() => new Date());
  let storage: ObjectStorage | undefined = options.storage;
  const allRoutes = [
    ...routes,
    ...createComplianceRoutes({ evidence, now }),
    ...createReportRoutes({
      evidence,
      now,
      storage: () => (storage ??= createS3Storage(loadStorageConfig())),
    }),
    ...createDashboardRoute({ evidence, now }),
    ...(options.extraRoutes?.({ env, mailer, hasher, redis }) ?? []),
    ...createDocumentRoutes({
      evidence,
      now,
      storage: () => (storage ??= createS3Storage(loadStorageConfig())),
    }),
    ...createLanguageRoutes({ now }),
  ];
  const router = createRouter({ auth, env, hasher }, allRoutes);
  return {
    auth,
    env,
    routes: allRoutes,
    handle: (request) => router.handle(request),
    ready: () =>
      checkReadiness({
        database: () => pingDatabase(),
        redis: async () => {
          if ((await redis.ping()) !== 'PONG') throw new Error('unexpected_reply');
        },
        object_store: () => (storage ??= createS3Storage(loadStorageConfig())).ping(),
      }),
    async close() {
      if (!options.redis) await redis.quit();
      if (!options.mailer && mailer instanceof SmtpMailer) mailer.close();
    },
  };
}
