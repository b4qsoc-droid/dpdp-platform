import 'server-only';
import { createAuthServer, type AuthServer } from '@dpdp/auth';

/**
 * The one auth/API server of this process. It is created lazily and kept on globalThis so that
 * dev-mode module reloads do not open a new Redis connection and a new Better Auth instance each time.
 * All route logic lives in @dpdp/auth: this app only hands requests to it.
 */
const holder = globalThis as typeof globalThis & { __dpdpAuthServer?: AuthServer };

export function getServer(): AuthServer {
  holder.__dpdpAuthServer ??= createAuthServer();
  return holder.__dpdpAuthServer;
}
