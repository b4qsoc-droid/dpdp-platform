import { CONFIGURATION_FAILURE } from '@dpdp/auth';
import { getServer } from '@/lib/server';

// Readiness: 200 when the database, Redis and the object store all answer, 503 otherwise. The body
// names the failed dependency and nothing else (no hostnames, error text or versions).
// See docs/openapi.yaml (getReady).
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(): Promise<Response> {
  let report;
  try {
    report = await getServer().ready();
  } catch {
    // The server could not be constructed: the environment is invalid. Names are logged by loadAuthEnv.
    report = CONFIGURATION_FAILURE;
  }
  return Response.json(report, {
    status: report.status === 'ready' ? 200 : 503,
    headers: { 'cache-control': 'no-store' },
  });
}
