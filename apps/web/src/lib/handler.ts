import 'server-only';
import { getServer } from './server';

/** Hands a Fetch API request to @dpdp/auth (Better Auth under /api/auth, the REST router under /api/v1). */
export function handle(request: Request): Promise<Response> {
  return getServer().handle(request);
}
