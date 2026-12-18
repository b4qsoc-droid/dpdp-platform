import 'server-only';
import { createAuthServer, type AuthServer } from '@dpdp/auth';
import { createConsentRoutes } from '@dpdp/consent';
import { createPrivacyRoutes } from '@dpdp/privacy';
import { createWebhookRoutes } from '@dpdp/webhooks';

/**
 * The one auth/API server of this process. It is created lazily and kept on globalThis so that
 * dev-mode module reloads do not open a new Redis connection and a new Better Auth instance each time.
 * Route logic lives in the packages: @dpdp/auth (identity, tenant, compliance), @dpdp/consent
 * (applications, purposes, notices, consent, SDK) and @dpdp/privacy (privacy centre, rights requests,
 * grievances) and @dpdp/webhooks (signed webhook endpoints). This app only wires them to one Redis, mailer and hasher and hands requests over.
 */
const holder = globalThis as typeof globalThis & { __dpdpAuthServer?: AuthServer };

export function getServer(): AuthServer {
  holder.__dpdpAuthServer ??= createAuthServer({
    extraRoutes: ({ mailer, hasher, redis }) => [
      ...createConsentRoutes({ hasher, redis, publicBaseUrl: process.env.PUBLIC_BASE_URL }),
      ...createPrivacyRoutes({ hasher, mailer, redis }),
      ...createWebhookRoutes(),
    ],
  });
  return holder.__dpdpAuthServer;
}
