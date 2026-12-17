/**
 * Outbox relay: moves committed outbox events to BullMQ. The claim, the publish and the
 * "dispatched" mark happen in one database transaction (runOutboxRelayPass), so two relays never
 * hold the same event, and the BullMQ job id is the event id, so a repeat add is ignored.
 */
import {
  RelayError,
  runOutboxRelayPass,
  systemJobPayload,
  type ClaimedOutboxEvent,
  type RelayResult,
} from '@dpdp/database';
import type { WorkerEnv } from './env.js';
import { recordJobRun } from './job-runs.js';
import { log } from './log.js';
import { QUEUES, eventJobOptions, type Queues } from './queues.js';

export type EventPublisher = (event: ClaimedOutboxEvent) => Promise<void>;

export function bullPublisher(env: WorkerEnv, queues: Queues): EventPublisher {
  return async (event) => {
    try {
      await queues.events.add(
        'outbox-event',
        {
          ...systemJobPayload(event.tenantId),
          outboxEventId: event.id,
          eventType: event.eventType,
        },
        eventJobOptions(env, event.id),
      );
    } catch {
      // Never keep the library's message: it can carry connection details.
      throw new RelayError('queue_unavailable');
    }
    try {
      await recordJobRun(systemJobPayload(event.tenantId), {
        queue: QUEUES.events,
        jobName: 'outbox-event',
        jobId: event.id,
        status: 'QUEUED',
        attempts: 0,
        summary: { outboxEventId: event.id, eventType: event.eventType },
      });
    } catch {
      throw new RelayError('job_run_failed');
    }
  };
}

export interface RelayHandle {
  stop(): Promise<void>;
}

export function relayOnce(
  env: WorkerEnv,
  publish: EventPublisher,
  now?: () => Date,
): Promise<RelayResult> {
  return runOutboxRelayPass({
    batchSize: env.RELAY_BATCH_SIZE,
    maxAttempts: env.RELAY_MAX_ATTEMPTS,
    baseDelayMs: env.RELAY_BASE_DELAY_MS,
    maxDelayMs: env.RELAY_MAX_DELAY_MS,
    publish,
    ...(now ? { now } : {}),
  });
}

/** Polls until stopped. A full batch is followed by another pass at once; otherwise it sleeps. */
export function startRelay(env: WorkerEnv, publish: EventPublisher): RelayHandle {
  let stopped = false;
  let wake: (() => void) | null = null;
  const loop = (async () => {
    while (!stopped) {
      let busy = false;
      try {
        const result = await relayOnce(env, publish);
        busy = result.claimed >= env.RELAY_BATCH_SIZE;
        if (result.claimed > 0) log('info', 'relay_pass', { ...result });
      } catch {
        log('error', 'relay_pass_failed', { code: 'relay_error' });
      }
      if (!busy && !stopped) {
        await new Promise<void>((resolve) => {
          wake = resolve;
          setTimeout(resolve, env.RELAY_POLL_MS).unref();
        });
      }
    }
  })();
  return {
    stop: async () => {
      stopped = true;
      wake?.();
      await loop;
    },
  };
}
