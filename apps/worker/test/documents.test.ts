/**
 * M28 in the worker: document exports (PDF and Markdown) as report jobs, and review-date reminders.
 * Real Postgres (RLS, triggers), in-memory object storage, fake PDF renderer. Synthetic text only.
 */
import { createHash } from 'node:crypto';
import { seedMembership, seedUser, type OwnerClient } from '@dpdp/database/test-support';
import { createMemoryStorage, type MemoryStorage } from '@dpdp/storage';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { WorkerEnv } from '../src/env.js';
import { createFakePdfRenderer } from '../src/pdf.js';
import type { Queues } from '../src/queues.js';
import { runReminderScan } from '../src/reminders.js';
import { processReportJob, type ReportDeps } from '../src/reports.js';
import {
  clearPendingOutbox,
  fakeJob,
  newTenant,
  ownerClient,
  testEnv,
  testQueues,
  type TestTenant,
} from './support/helpers.js';

const DAY = 24 * 3_600_000;
const sha256 = (b: string | Uint8Array) => createHash('sha256').update(b).digest('hex');

let owner: OwnerClient;
let storage: MemoryStorage;
let pdf: ReturnType<typeof createFakePdfRenderer>;
let deps: ReportDeps;
let env: WorkerEnv;
let queues: Queues;

beforeAll(() => {
  owner = ownerClient();
  storage = createMemoryStorage();
  pdf = createFakePdfRenderer();
  deps = { storage, pdf, now: () => new Date('2026-12-18T10:00:00.000Z') };
  env = testEnv();
  queues = testQueues(env);
});
afterAll(async () => {
  // Leave nothing due for review: the reminder scan is global, and other suites count what it queues.
  await owner.document.updateMany({
    where: { title: { startsWith: 'TEST d' } },
    data: { reviewDueAt: null },
  });
  await queues.close();
  await clearPendingOutbox(owner);
  await owner.$disconnect();
});

const APPROVED_BODY =
  '# TEST-TEMPLATE-1\n\nSynthetic approved text.\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n';

/** A document with one approved content version, written as the owner role. */
async function approvedDocument(
  t: TestTenant,
  opts: { ownerUserId?: string; reviewDueAt?: Date | null; status?: 'APPROVED' | 'PUBLISHED' } = {},
) {
  const doc = await owner.document.create({
    data: {
      tenantId: t.tenantId,
      title: 'TEST document',
      documentType: 'TEST_TYPE',
      status: 'DRAFT',
      ownerUserId: opts.ownerUserId ?? t.adminId,
      currentVersionNo: 1,
      reviewDueAt: opts.reviewDueAt ?? null,
    },
  });
  const v = await owner.documentVersion.create({
    data: {
      tenantId: t.tenantId,
      documentId: doc.id,
      version: 1,
      content: { format: 'markdown', draft_body: APPROVED_BODY },
      contentHash: sha256(APPROVED_BODY),
      createdById: t.adminId,
    },
  });
  const at = new Date('2026-12-10T00:00:00.000Z');
  await owner.documentVersion.update({
    where: { id: v.id },
    data: {
      submittedById: t.adminId,
      submittedAt: at,
      approvedById: t.adminId,
      approvedAt: at,
      selfApproved: true,
      content: { format: 'markdown', draft_body: APPROVED_BODY, body: APPROVED_BODY },
    },
  });
  await owner.document.update({
    where: { id: doc.id },
    data: { status: opts.status ?? 'APPROVED' },
  });
  return doc.id;
}

async function queueExport(t: TestTenant, documentId: string, format: 'PDF' | 'MARKDOWN') {
  const row = await owner.reportSnapshot.create({
    data: {
      tenantId: t.tenantId,
      reportType: 'DOCUMENT',
      format,
      status: 'QUEUED',
      parameters: { document_id: documentId, version: 1 },
      requestedById: t.adminId,
    },
  });
  return row.id;
}

describe('document exports', () => {
  it('Markdown: the stored file is exactly the approved text, so its hash is the approved hash', async () => {
    const t = await newTenant(owner);
    const docId = await approvedDocument(t);
    const id = await queueExport(t, docId, 'MARKDOWN');
    const outcome = await processReportJob(
      fakeJob({ tenantId: t.tenantId, reportId: id }, id),
      deps,
    );
    expect(outcome.status).toBe('succeeded');
    const row = await owner.reportSnapshot.findUniqueOrThrow({
      where: { id },
      include: { fileObject: true },
    });
    expect(row.status).toBe('SUCCEEDED');
    expect(row.rowCount).toBeNull();
    const file = row.fileObject!;
    expect(file.mimeType).toMatch(/^text\/markdown/);
    expect(file.objectKey).toBe(`t/${t.tenantId}/reports/${id}.md`);
    const bytes = storage.read({ bucket: file.bucket, key: file.objectKey })!;
    expect(Buffer.from(bytes).toString('utf8')).toBe(APPROVED_BODY);
    expect(row.sha256).toBe(sha256(APPROVED_BODY));
    const version = await owner.documentVersion.findFirstOrThrow({ where: { documentId: docId } });
    expect(row.sha256).toBe(version.contentHash);
  });

  it('PDF: rendered from the approved text with the document record, never from the draft', async () => {
    const t = await newTenant(owner);
    const docId = await approvedDocument(t);
    const id = await queueExport(t, docId, 'PDF');
    const before = pdf.rendered.length;
    const outcome = await processReportJob(
      fakeJob({ tenantId: t.tenantId, reportId: id }, id),
      deps,
    );
    expect(outcome.status).toBe('succeeded');
    const html = pdf.rendered.slice(before).join('');
    expect(html).toContain('Synthetic approved text.');
    expect(html).toContain('<table');
    expect(html).toContain(sha256(APPROVED_BODY));
    const row = await owner.reportSnapshot.findUniqueOrThrow({
      where: { id },
      include: { fileObject: true },
    });
    expect(row.fileObject!.mimeType).toBe('application/pdf');
  });

  it("a job naming another workspace's document fails without reading it", async () => {
    const a = await newTenant(owner);
    const b = await newTenant(owner);
    const theirs = await approvedDocument(b);
    const id = await queueExport(a, theirs, 'MARKDOWN');
    const outcome = await processReportJob(
      fakeJob({ tenantId: a.tenantId, reportId: id }, id),
      deps,
    );
    expect(outcome.status).not.toBe('succeeded');
    const row = await owner.reportSnapshot.findUniqueOrThrow({ where: { id } });
    expect(row.fileObjectId).toBeNull();
  });
});

describe('document review reminders', () => {
  const remindersOf = (tenantId: string) =>
    owner.notification.findMany({
      where: { tenantId, dedupeKey: { startsWith: 'rem:document_review_due:' } },
    });

  it('reminds the owner once per review date, in app and by email', async () => {
    const t = await newTenant(owner);
    const officer = await seedUser(owner);
    await seedMembership(owner, t.tenantId, officer.id, 'PRIVACY_OFFICER');
    const now = new Date();
    const due = new Date(now.getTime() + 10 * DAY);
    const docId = await approvedDocument(t, { ownerUserId: officer.id, reviewDueAt: due });

    const first = await runReminderScan(env, queues, now);
    expect(first.created).toBeGreaterThanOrEqual(2);
    const rows = await remindersOf(t.tenantId);
    expect(rows).toHaveLength(2);
    expect(rows.every((n) => n.recipientUserId === officer.id)).toBe(true);
    expect(rows.every((n) => n.templateKey === 'document_review_due')).toBe(true);
    expect(rows.every((n) => n.relatedType === 'document' && n.relatedId === docId)).toBe(true);

    // Later days add nothing for the same review date...
    await runReminderScan(env, queues, new Date(now.getTime() + DAY));
    await runReminderScan(env, queues, new Date(now.getTime() + 3 * DAY));
    expect(await remindersOf(t.tenantId)).toHaveLength(2);
    // ...a new review date is a new reminder.
    await owner.document.update({
      where: { id: docId },
      data: { reviewDueAt: new Date(now.getTime() + 12 * DAY) },
    });
    await runReminderScan(env, queues, now);
    expect(await remindersOf(t.tenantId)).toHaveLength(4);
  });

  it('falls back to the client admins when the owner is no longer an active member', async () => {
    const t = await newTenant(owner);
    const leaver = await seedUser(owner);
    const membership = await seedMembership(owner, t.tenantId, leaver.id, 'PRIVACY_OFFICER');
    const now = new Date();
    await approvedDocument(t, {
      ownerUserId: leaver.id,
      reviewDueAt: new Date(now.getTime() + 2 * DAY),
    });
    await owner.membership.update({
      where: { id: membership.id },
      data: { status: 'REVOKED', revokedAt: now, revokedById: t.adminId },
    });
    await runReminderScan(env, queues, now);
    const rows = await remindersOf(t.tenantId);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((n) => n.recipientUserId === t.adminId)).toBe(true);
  });

  it('ignores drafts, far-off dates, long-overdue dates and suspended workspaces', async () => {
    const now = new Date();
    const draft = await newTenant(owner);
    await owner.document.create({
      data: {
        tenantId: draft.tenantId,
        title: 'TEST draft',
        documentType: 'TEST_TYPE',
        status: 'DRAFT',
        ownerUserId: draft.adminId,
        reviewDueAt: new Date(now.getTime() + DAY),
      },
    });
    const far = await newTenant(owner);
    await approvedDocument(far, { reviewDueAt: new Date(now.getTime() + 40 * DAY) });
    const old = await newTenant(owner);
    await approvedDocument(old, { reviewDueAt: new Date(now.getTime() - 45 * DAY) });
    const suspended = await newTenant(owner, 'SUSPENDED');
    await approvedDocument(suspended, { reviewDueAt: new Date(now.getTime() + DAY) });

    await runReminderScan(env, queues, now);
    for (const t of [draft, far, old, suspended]) {
      expect(await remindersOf(t.tenantId), t.tenantId).toHaveLength(0);
    }
  });
});
