// Liveness: answers while the process can serve a request. It imports nothing that opens a connection
// (no database, Redis or object store), so a dependency outage never makes an orchestrator restart a
// healthy web process. Never cached. See docs/openapi.yaml (getHealth).
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export function GET(): Response {
  return Response.json({ status: 'ok' }, { headers: { 'cache-control': 'no-store' } });
}
