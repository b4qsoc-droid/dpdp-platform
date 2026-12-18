/** `report.requested` becomes exactly one job on the reports queue. */
import type { OwnerClient } from '@dpdp/database/test-support';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { processEvent } from '../src/events.js';
import type { Queues } from '../src/queues.js';
import {
  clearPendingOutbox,
  emit,
  fakeJob,
  newTenant,
  ownerClient,
  testEnv,
  testQueues,
} from './support/helpers.js';

let owner: OwnerClient;
let queues: Queues;
const env = testEnv();
beforeAll(() => {
  owner = ownerClient();
  queues = testQueues(env);
});
afterAll(async () => {
  await queues.close();
  await clearPendingOutbox(owner);
  await owner.$disconnect();
});

describe('report.requested', () => {
  it('adds one reports job with the report id as job id, however often it is delivered', async () => {
    const tenant = await newTenant(owner);
    const reportId = randomUUID();
    const id = await emit(owner, tenant.tenantId, 'report.requested', {
      report_id: reportId,
      report_type: 'TASKS',
      format: 'CSV',
    });
    const args = fakeJob(
      { tenantId: tenant.tenantId, outboxEventId: id, eventType: 'report.requested' },
      id,
    );
    const first = await processEvent(args as never, env, queues);
    const second = await processEvent(args as never, env, queues);
    expect(first.reportsQueued).toBe(1);
    expect(second.reportsQueued).toBe(1);
    const job = await queues.reports.getJob(reportId);
    expect(job?.data).toMatchObject({ tenantId: tenant.tenantId, reportId });
    expect(await queues.reports.getJobCounts('waiting')).toMatchObject({ waiting: 1 });
  });

  it('a payload without a report id queues nothing', async () => {
    const tenant = await newTenant(owner);
    const id = await emit(owner, tenant.tenantId, 'report.requested', { report_id: 'nope' });
    const args = fakeJob(
      { tenantId: tenant.tenantId, outboxEventId: id, eventType: 'report.requested' },
      id,
    );
    expect((await processEvent(args as never, env, queues)).reportsQueued).toBeUndefined();
  });
});
