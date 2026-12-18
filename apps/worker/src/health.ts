/**
 * Worker health endpoints, for the orchestrator and `docker compose` healthchecks.
 *
 *   GET /health  liveness: 200 while the process answers. Checks no dependency, so a Redis or database
 *                outage cannot make an orchestrator restart-loop healthy workers.
 *   GET /ready   200 when the database, Redis (and the object store, when configured) answer; 503 and
 *                the names of the failed dependencies otherwise. No hostnames, error text or versions.
 *
 * It listens on WORKER_HEALTH_PORT (0 disables it). It serves nothing else and takes no input.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { errorFields } from '@dpdp/logging';
import { log } from './log.js';

export type WorkerCheck = 'database' | 'redis' | 'object_store';

export interface WorkerReadiness {
  status: 'ready' | 'unavailable';
  checks: Partial<Record<WorkerCheck, 'ok' | 'fail'>>;
  failed: WorkerCheck[];
}

export type WorkerProbes = Partial<Record<WorkerCheck, () => Promise<unknown>>>;

async function probe(name: WorkerCheck, run: () => Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      Promise.resolve().then(run),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('probe_timeout')), ms);
      }),
    ]);
    return true;
  } catch (error) {
    log('warn', 'readiness_check_failed', { check: name, ...errorFields(error) });
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function checkWorkerReadiness(
  probes: WorkerProbes,
  timeoutMs = 2000,
): Promise<WorkerReadiness> {
  const names = Object.keys(probes) as WorkerCheck[];
  const results = await Promise.all(names.map((n) => probe(n, probes[n]!, timeoutMs)));
  const checks: WorkerReadiness['checks'] = {};
  const failed: WorkerCheck[] = [];
  names.forEach((name, i) => {
    checks[name] = results[i] ? 'ok' : 'fail';
    if (!results[i]) failed.push(name);
  });
  return { status: failed.length === 0 ? 'ready' : 'unavailable', checks, failed };
}

export function startHealthServer(options: {
  port: number;
  host?: string;
  probes: WorkerProbes;
}): Promise<{ server: Server; port: number; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    const path = (req.url ?? '').split('?')[0];
    if (req.method !== 'GET') return send(405, { status: 'method_not_allowed' });
    if (path === '/health') return send(200, { status: 'ok' });
    if (path === '/ready') {
      return void checkWorkerReadiness(options.probes).then(
        (report) => send(report.status === 'ready' ? 200 : 503, report),
        () => send(503, { status: 'unavailable', checks: {}, failed: [] }),
      );
    }
    return send(404, { status: 'not_found' });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host ?? '0.0.0.0', () => {
      resolve({
        server,
        port: (server.address() as AddressInfo).port,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}
