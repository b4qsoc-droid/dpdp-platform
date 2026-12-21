import 'server-only';
import { createAuthServer, type AuthServer } from '@dpdp/auth';
import { composeRoutes } from './compose-routes';

/**
 * The one auth/API server of this process. It is created lazily and kept on globalThis so that
 * dev-mode module reloads do not open a new Redis connection and a new Better Auth instance each time.
 * Route logic lives in the packages: @dpdp/auth (identity, tenant, compliance), @dpdp/consent
 * (applications, purposes, notices, consent, SDK), @dpdp/privacy (privacy centre, rights requests,
 * grievances), @dpdp/webhooks (signed webhook endpoints) and @dpdp/governance. This app only wires them
 * to one Redis, mailer and hasher (composeRoutes) and hands requests over.
 */
const holder = globalThis as typeof globalThis & { __dpdpAuthServer?: AuthServer };

export function getServer(): AuthServer {
  holder.__dpdpAuthServer ??= createAuthServer({ extraRoutes: composeRoutes });
  return holder.__dpdpAuthServer;
}
