/**
 * Readiness: can this process do useful work right now? Used by GET /api/ready.
 *
 * Every dependency is probed with a read-only call under a hard time limit, in parallel. The report
 * names which dependency failed and NOTHING else: no hostnames, no error text, no versions, no
 * credentials. The error class and code go to the log (see @dpdp/logging), keyed by the check name.
 */
import { errorFields } from '@dpdp/logging';
import { logger } from './log.js';

export const READINESS_CHECKS = ['database', 'redis', 'object_store'] as const;
export type ReadinessCheckName = (typeof READINESS_CHECKS)[number];

export interface ReadinessReport {
  status: 'ready' | 'unavailable';
  checks: Record<ReadinessCheckName, 'ok' | 'fail'>;
  failed: (ReadinessCheckName | 'configuration')[];
}

export type ReadinessProbes = Record<ReadinessCheckName, () => Promise<unknown>>;

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('probe_timeout')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function checkReadiness(
  probes: ReadinessProbes,
  options: { timeoutMs?: number } = {},
): Promise<ReadinessReport> {
  const timeoutMs = options.timeoutMs ?? 2000;
  const results = await Promise.all(
    READINESS_CHECKS.map(async (name) => {
      try {
        await withTimeout(Promise.resolve().then(probes[name]), timeoutMs);
        return [name, 'ok'] as const;
      } catch (error) {
        logger.warn('readiness_check_failed', { check: name, ...errorFields(error) });
        return [name, 'fail'] as const;
      }
    }),
  );
  const checks = Object.fromEntries(results) as ReadinessReport['checks'];
  const failed = READINESS_CHECKS.filter((n) => checks[n] === 'fail');
  return { status: failed.length === 0 ? 'ready' : 'unavailable', checks, failed };
}

/** The report for a server that could not even be constructed (invalid environment). */
export const CONFIGURATION_FAILURE: ReadinessReport = {
  status: 'unavailable',
  checks: { database: 'fail', redis: 'fail', object_store: 'fail' },
  failed: ['configuration'],
};
