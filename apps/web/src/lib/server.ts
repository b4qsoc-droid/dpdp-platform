import 'server-only';
import { createAuthServer, type AuthServer } from '@dpdp/auth';
import { createGovernanceRoutes } from '@dpdp/governance/routes';
import { createS3Storage, loadStorageConfig, type ObjectStorage } from '@dpdp/storage';

/**
 * The one auth/API server of this process. It is created lazily and kept on globalThis so that
 * dev-mode module reloads do not open a new Redis connection and a new Better Auth instance each time.
 * All route logic lives in @dpdp/auth (and, for governance, @dpdp/governance): this app only hands
 * requests to it. Governance routes run through the same router, so every check applies to them.
 */
const holder = globalThis as typeof globalThis & { __dpdpAuthServer?: AuthServer };

let storage: ObjectStorage | undefined;
const lazyStorage = () => (storage ??= createS3Storage(loadStorageConfig()));

export function getServer(): AuthServer {
  holder.__dpdpAuthServer ??= createAuthServer({
    extraRoutes: () => createGovernanceRoutes({ storage: lazyStorage }),
  });
  return holder.__dpdpAuthServer;
}
