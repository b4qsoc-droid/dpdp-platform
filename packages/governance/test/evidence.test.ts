import { randomUUID } from 'node:crypto';
import { can } from '@dpdp/auth';
import { withTenant, type MembershipRole, type TenantContext } from '@dpdp/database';
import { seedMembership, seedUser, type OwnerClient } from '@dpdp/database/test-support';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDownloadUrl,
  createEvidence,
  expireEvidence,
  getEvidence,
  linkEvidence,
  listEvidence,
  recordScanResult,
  reviewEvidence,
  runEvidenceExpiryJob,
  startUpload,
  type EvidenceCreate,
} from '../src/index.js';
import { createGovernanceRoutes } from '../src/routes.js';
import {
  createTestTenant,
  ownerClient,
  seedVerifiedControl,
  tenantContextFor,
  type TestTenant,
} from './support/fixtures.js';
import { PDF_BYTES, createMemoryStorage, sha256Hex } from './support/memory-storage.js';
import { billingWith } from './support/billing.js';

const storage = createMemoryStorage();
const NOW = new Date('2027-01-05T10:00:00.000Z');
const FUTURE = '2027-06-01T00:00:00.000Z';

let owner: OwnerClient;
let A: TestTenant;
let B: TestTenant;
let ctxA: TenantContext;
let ctxB: TenantContext;
let reviewerId: string;
let deptOwnerId: string;

const submitter = () => ({ userId: A.adminUserId });
const reviewer = () => ({ userId: reviewerId });

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toMatchObject({ name: 'GovernanceError', code });
}

/** Starts an upload, "uploads" the bytes into quarantine, returns the file id. */
async function uploadFile(
  bytes: Uint8Array,
  name = 'policy.pdf',
  who = submitter(),
  ctx = ctxA,
  declared = sha256Hex(bytes),
) {
  const started = await withTenant(ctx, (db) =>
    startUpload(db, ctx, who, storage, {
      file_name: name,
      size_bytes: bytes.length,
      sha256: declared,
    }),
  );
  const file = await withTenant(ctx, (db) =>
    db.fileObject.findFirstOrThrow({ where: { id: started.file_object_id } }),
  );
  storage.put({ bucket: file.bucket, key: file.objectKey }, bytes);
  return { id: started.file_object_id, file, started };
}

const fileEvidence = (
  file_object_id: string,
  over: Partial<EvidenceCreate> = {},
): EvidenceCreate => ({
  title: 'Access policy',
  evidence_type: 'FILE',
  file_object_id,
  source: 'Manual upload',
  collected_at: '2027-01-04T09:00:00.000Z',
  links: [],
  ...over,
});

async function submit(
  over: Partial<EvidenceCreate> = {},
  bytes: Uint8Array = new TextEncoder().encode('%PDF-1.7 ' + randomUUID()),
) {
  const up = await uploadFile(bytes);
  return withTenant(ctxA, (db) =>
    createEvidence(db, ctxA, submitter(), storage, fileEvidence(up.id, over), NOW),
  );
}

async function scanClean(fileObjectId: string) {
  await withTenant(ctxA, (db) => recordScanResult(db, ctxA, storage, fileObjectId, 'CLEAN', NOW));
}

beforeAll(async () => {
  owner = ownerClient();
  A = await createTestTenant(owner);
  B = await createTestTenant(owner);
  ctxA = await tenantContextFor(A.tenantId);
  ctxB = await tenantContextFor(B.tenantId);
  const rev = await seedUser(owner);
  await seedMembership(owner, A.tenantId, rev.id, 'PRIVACY_OFFICER');
  reviewerId = rev.id;
  const dept = await seedUser(owner);
  await seedMembership(owner, A.tenantId, dept.id, 'DEPARTMENT_OWNER');
  deptOwnerId = dept.id;
});

afterAll(async () => {
  await owner.$disconnect();
});

describe('upload and quarantine', () => {
  it('registers the file in quarantine under the tenant prefix with a signed PUT', async () => {
    const { started, file } = await uploadFile(PDF_BYTES);
    expect(started.upload).toMatchObject({ method: 'PUT' });
    expect(started.upload.headers['content-length']).toBe(String(PDF_BYTES.length));
    expect(started.expires_in).toBe(300);
    expect(file).toMatchObject({
      bucket: storage.buckets.quarantine,
      scanStatus: 'PENDING',
      purpose: 'EVIDENCE',
      uploadedById: A.adminUserId,
    });
    expect(file.objectKey.startsWith(`t/${A.tenantId}/evidence/`)).toBe(true);
    expect(file.sha256).toBe(sha256Hex(PDF_BYTES));
  });

  it('refuses a type that is not allowed, before issuing any URL', async () => {
    const before = storage.signed.upload.length;
    await expectCode(
      withTenant(ctxA, (db) =>
        startUpload(db, ctxA, submitter(), storage, {
          file_name: 'run.exe',
          size_bytes: 10,
          sha256: sha256Hex(PDF_BYTES),
        }),
      ),
      'file_rejected',
    );
    expect(storage.signed.upload.length).toBe(before);
  });
});

describe('attaching a file', () => {
  it('verifies the content, records the sha256 and the detected type', async () => {
    const ev = await submit();
    expect(ev).toMatchObject({
      status: 'SUBMITTED',
      evidence_type: 'FILE',
      submitted_by_id: A.adminUserId,
    });
    expect(ev.file).toMatchObject({
      display_name: 'policy.pdf',
      mime_type: 'application/pdf',
      scan_status: 'PENDING',
    });
    expect(ev.sha256).toHaveLength(64);
  });

  it('is not ready until the bytes are uploaded', async () => {
    const started = await withTenant(ctxA, (db) =>
      startUpload(db, ctxA, submitter(), storage, {
        file_name: 'late.pdf',
        size_bytes: 5,
        sha256: sha256Hex(PDF_BYTES),
      }),
    );
    await expectCode(
      withTenant(ctxA, (db) =>
        createEvidence(db, ctxA, submitter(), storage, fileEvidence(started.file_object_id), NOW),
      ),
      'file_not_ready',
    );
  });

  it('rejects and deletes a disguised file, a wrong size and a wrong checksum', async () => {
    const exe = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03]);
    const disguised = await uploadFile(exe, 'invoice.pdf');
    await expect(
      withTenant(ctxA, (db) =>
        createEvidence(db, ctxA, submitter(), storage, fileEvidence(disguised.id), NOW),
      ),
    ).rejects.toMatchObject({
      code: 'file_rejected',
      details: { reason: 'content_type_not_allowed' },
    });
    expect(storage.has({ bucket: disguised.file.bucket, key: disguised.file.objectKey })).toBe(
      false,
    );

    const wrongSize = await uploadFile(PDF_BYTES);
    storage.put(
      { bucket: wrongSize.file.bucket, key: wrongSize.file.objectKey },
      new Uint8Array([...PDF_BYTES, 1, 2, 3]),
    );
    await expect(
      withTenant(ctxA, (db) =>
        createEvidence(db, ctxA, submitter(), storage, fileEvidence(wrongSize.id), NOW),
      ),
    ).rejects.toMatchObject({ details: { reason: 'size_mismatch' } });

    const wrongHash = await uploadFile(
      PDF_BYTES,
      'x.pdf',
      submitter(),
      ctxA,
      sha256Hex(new Uint8Array([1])),
    );
    await expect(
      withTenant(ctxA, (db) =>
        createEvidence(db, ctxA, submitter(), storage, fileEvidence(wrongHash.id), NOW),
      ),
    ).rejects.toMatchObject({ details: { reason: 'checksum_mismatch' } });
  });

  it('only your own, unused, same-tenant upload can be attached', async () => {
    const mine = await uploadFile(new TextEncoder().encode('%PDF-1.7 own ' + randomUUID()));
    await expectCode(
      withTenant(ctxA, (db) =>
        createEvidence(db, ctxA, reviewer(), storage, fileEvidence(mine.id), NOW),
      ),
      'invalid_reference',
    );
    await withTenant(ctxA, (db) =>
      createEvidence(db, ctxA, submitter(), storage, fileEvidence(mine.id), NOW),
    );
    await expectCode(
      withTenant(ctxA, (db) =>
        createEvidence(
          db,
          ctxA,
          submitter(),
          storage,
          fileEvidence(mine.id, { title: 'again' }),
          NOW,
        ),
      ),
      'conflict',
    );
    await expectCode(
      withTenant(ctxB, (db) =>
        createEvidence(db, ctxB, { userId: B.adminUserId }, storage, fileEvidence(mine.id), NOW),
      ),
      'invalid_reference',
    );
  });

  it('an infected file cannot become evidence', async () => {
    const up = await uploadFile(new TextEncoder().encode('%PDF-1.7 bad ' + randomUUID()));
    await withTenant(ctxA, (db) => recordScanResult(db, ctxA, storage, up.id, 'INFECTED', NOW));
    expect(storage.has({ bucket: up.file.bucket, key: up.file.objectKey })).toBe(false);
    await expectCode(
      withTenant(ctxA, (db) =>
        createEvidence(db, ctxA, submitter(), storage, fileEvidence(up.id), NOW),
      ),
      'file_rejected',
    );
  });
});

describe('other evidence types and links', () => {
  it('accepts a URL, an attestation and a system record, each with a fingerprint', async () => {
    const base = {
      title: 'Control note',
      source: 'Consent ledger export',
      collected_at: '2027-01-04T09:00:00.000Z',
      links: [],
    };
    const url = await withTenant(ctxA, (db) =>
      createEvidence(
        db,
        ctxA,
        submitter(),
        storage,
        { ...base, evidence_type: 'URL', url: 'https://policies.example.invalid/privacy' },
        NOW,
      ),
    );
    const att = await withTenant(ctxA, (db) =>
      createEvidence(
        db,
        ctxA,
        submitter(),
        storage,
        { ...base, evidence_type: 'ATTESTATION' },
        NOW,
      ),
    );
    const rec = await withTenant(ctxA, (db) =>
      createEvidence(
        db,
        ctxA,
        submitter(),
        storage,
        { ...base, evidence_type: 'SYSTEM_RECORD' },
        NOW,
      ),
    );
    for (const e of [url, att, rec]) {
      expect(e).toMatchObject({ status: 'SUBMITTED', file: null });
      expect(e.sha256).toMatch(/^[a-f0-9]{64}$/);
    }
    expect(att.sha256).not.toBe(rec.sha256);
  });

  it('rejects a future collection date and an expiry in the past', async () => {
    const base = { title: 't', source: 's', evidence_type: 'ATTESTATION' as const, links: [] };
    await expectCode(
      withTenant(ctxA, (db) =>
        createEvidence(
          db,
          ctxA,
          submitter(),
          storage,
          { ...base, collected_at: '2027-03-01T00:00:00.000Z' },
          NOW,
        ),
      ),
      'validation_failed',
    );
    await expectCode(
      withTenant(ctxA, (db) =>
        createEvidence(
          db,
          ctxA,
          submitter(),
          storage,
          {
            ...base,
            collected_at: '2026-12-01T00:00:00.000Z',
            expires_at: '2026-12-31T00:00:00.000Z',
          },
          NOW,
        ),
      ),
      'validation_failed',
    );
  });

  it('links to a control once, and refuses a control from another tenant', async () => {
    const control = await seedVerifiedControl(owner, A.tenantId, A.adminUserId);
    const foreign = await seedVerifiedControl(owner, B.tenantId, B.adminUserId);
    const ev = await submit();
    const linked = await withTenant(ctxA, (db) =>
      linkEvidence(db, ctxA, submitter(), ev.id, { control_id: control.id }),
    );
    expect(linked.links).toMatchObject([{ control_id: control.id }]);
    await expectCode(
      withTenant(ctxA, (db) =>
        linkEvidence(db, ctxA, submitter(), ev.id, { control_id: control.id }),
      ),
      'conflict',
    );
    await expectCode(
      withTenant(ctxA, (db) =>
        linkEvidence(db, ctxA, submitter(), ev.id, { control_id: foreign.id }),
      ),
      'invalid_reference',
    );
    const filtered = await withTenant(ctxA, (db) =>
      listEvidence(db, { cursor: null, limit: 50, controlId: control.id }),
    );
    expect(filtered.data.map((e) => e.id)).toEqual([ev.id]);
  });
});

describe('review (M38)', () => {
  it('the submitter cannot review their own evidence, in the service or the database', async () => {
    const ev = await submit();
    await expectCode(
      withTenant(ctxA, (db) =>
        reviewEvidence(
          db,
          ctxA,
          submitter(),
          ev.id,
          { decision: 'APPROVED', rationale: 'Looks fine' },
          NOW,
        ),
      ),
      'separation_of_duties',
    );
    // The database trigger holds even if the service check were bypassed.
    await expect(
      owner.evidenceReview.create({
        data: {
          tenantId: A.tenantId,
          evidenceId: ev.id,
          reviewerUserId: A.adminUserId,
          decision: 'APPROVED',
          rationale: 'bypass',
        },
      }),
    ).rejects.toThrow(/reviewer must differ/);
  });

  it('approval needs a CLEAN file and a rationale; it sets the expiry and records the review', async () => {
    const ev = await submit();
    await expectCode(
      withTenant(ctxA, (db) =>
        reviewEvidence(db, ctxA, reviewer(), ev.id, { decision: 'APPROVED', rationale: 'ok' }, NOW),
      ),
      'file_not_ready',
    );
    await scanClean(ev.file_object_id!);
    const moved = await withTenant(ctxA, (db) =>
      db.fileObject.findFirstOrThrow({ where: { id: ev.file_object_id! } }),
    );
    expect(moved).toMatchObject({ bucket: storage.buckets.evidence, scanStatus: 'CLEAN' });
    expect(storage.has({ bucket: storage.buckets.quarantine, key: moved.objectKey })).toBe(false);
    expect(storage.has({ bucket: storage.buckets.evidence, key: moved.objectKey })).toBe(true);

    await expectCode(
      withTenant(ctxA, (db) =>
        reviewEvidence(
          db,
          ctxA,
          reviewer(),
          ev.id,
          { decision: 'APPROVED', rationale: 'ok', valid_until: '2027-01-01T00:00:00.000Z' },
          NOW,
        ),
      ),
      'validation_failed',
    );
    const approved = await withTenant(ctxA, (db) =>
      reviewEvidence(
        db,
        ctxA,
        reviewer(),
        ev.id,
        { decision: 'APPROVED', rationale: 'Matches the control criteria', valid_until: FUTURE },
        NOW,
      ),
    );
    expect(approved).toMatchObject({ status: 'ACCEPTED', expires_at: FUTURE });
    expect(approved.latest_review).toMatchObject({
      decision: 'APPROVED',
      reviewer_user_id: reviewerId,
      valid_until: FUTURE,
      rationale: 'Matches the control criteria',
    });
    const audit = await withTenant(ctxA, (db) =>
      db.auditEvent.findFirstOrThrow({
        where: { targetId: ev.id, action: 'evidence.reviewed' },
        select: { metadata: true },
      }),
    );
    expect(audit.metadata).toEqual({ decision: 'APPROVED', from_status: 'SUBMITTED' });
  });

  it('a rejection ends the review; a rejected item cannot be reviewed again', async () => {
    const ev = await submit();
    const rejected = await withTenant(ctxA, (db) =>
      reviewEvidence(
        db,
        ctxA,
        reviewer(),
        ev.id,
        { decision: 'REJECTED', rationale: 'Wrong period' },
        NOW,
      ),
    );
    expect(rejected.status).toBe('REJECTED');
    await expectCode(
      withTenant(ctxA, (db) =>
        reviewEvidence(
          db,
          ctxA,
          reviewer(),
          ev.id,
          { decision: 'APPROVED', rationale: 'again' },
          NOW,
        ),
      ),
      'invalid_state',
    );
  });

  it('revoking an accepted item reopens the verified control and tells the readiness engine', async () => {
    const control = await seedVerifiedControl(owner, A.tenantId, A.adminUserId);
    const ev = await submit({ links: [{ control_id: control.id }] });
    await scanClean(ev.file_object_id!);
    await withTenant(ctxA, (db) =>
      reviewEvidence(
        db,
        ctxA,
        reviewer(),
        ev.id,
        { decision: 'APPROVED', rationale: 'ok', valid_until: FUTURE },
        NOW,
      ),
    );
    await withTenant(ctxA, (db) =>
      reviewEvidence(
        db,
        ctxA,
        reviewer(),
        ev.id,
        { decision: 'REJECTED', rationale: 'Found to be outdated' },
        NOW,
      ),
    );
    const after = await withTenant(ctxA, (db) =>
      db.control.findFirstOrThrow({ where: { id: control.id }, select: { status: true } }),
    );
    expect(after.status).toBe('IN_REVIEW');
    const event = await withTenant(ctxA, (db) =>
      db.outboxEvent.findFirstOrThrow({
        where: { aggregateId: ev.id, eventType: 'evidence.invalidated' },
      }),
    );
    expect(event.payload).toMatchObject({
      version: 1,
      data: { evidence_id: ev.id, reason: 'REJECTED', control_ids: [control.id] },
    });
  });
});

describe('expiry job', () => {
  it('expires accepted evidence past its date, reopens controls, writes one event, and is repeatable', async () => {
    const t = await createTestTenant(owner);
    const ctx = await tenantContextFor(t.tenantId);
    const rev = await seedUser(owner);
    await seedMembership(owner, t.tenantId, rev.id, 'PRIVACY_OFFICER');
    const control = await seedVerifiedControl(owner, t.tenantId, t.adminUserId);
    const ids: string[] = [];
    for (const validUntil of ['2027-02-01T00:00:00.000Z', '2027-09-01T00:00:00.000Z']) {
      const up = await uploadFile(
        new TextEncoder().encode('%PDF-1.7 ' + randomUUID()),
        'p.pdf',
        { userId: t.adminUserId },
        ctx,
      );
      const ev = await withTenant(ctx, (db) =>
        createEvidence(
          db,
          ctx,
          { userId: t.adminUserId },
          storage,
          fileEvidence(up.id, { links: [{ control_id: control.id }] }),
          NOW,
        ),
      );
      await withTenant(ctx, (db) => recordScanResult(db, ctx, storage, up.id, 'CLEAN', NOW));
      await withTenant(ctx, (db) =>
        reviewEvidence(
          db,
          ctx,
          { userId: rev.id },
          ev.id,
          { decision: 'APPROVED', rationale: 'ok', valid_until: validUntil },
          NOW,
        ),
      );
      ids.push(ev.id);
    }
    const later = new Date('2027-03-01T00:00:00.000Z');
    const result = await runEvidenceExpiryJob(
      { tenantId: t.tenantId, requestId: null, triggeredBy: null },
      later,
    );
    expect(result).toEqual({ expired: 1, controls_reopened: 1 });
    const state = await withTenant(ctx, async (db) => ({
      first: (await getEvidence(db, ids[0]!)).status,
      second: (await getEvidence(db, ids[1]!)).status,
      control: (
        await db.control.findFirstOrThrow({ where: { id: control.id }, select: { status: true } })
      ).status,
      history: await db.controlStatusEvent.findMany({
        where: { controlId: control.id },
        select: { fromStatus: true, toStatus: true, actorType: true },
      }),
      events: await db.outboxEvent.findMany({
        where: { eventType: 'evidence.invalidated' },
        select: { aggregateId: true, payload: true },
      }),
    }));
    expect(state).toMatchObject({ first: 'EXPIRED', second: 'ACCEPTED', control: 'IN_REVIEW' });
    expect(state.history).toEqual([
      { fromStatus: 'VERIFIED', toStatus: 'IN_REVIEW', actorType: 'SYSTEM' },
    ]);
    expect(state.events).toHaveLength(1);
    expect(state.events[0]).toMatchObject({
      aggregateId: ids[0],
      payload: { data: { reason: 'EXPIRED', control_ids: [control.id] } },
    });
    // A second run has nothing left to do.
    expect(
      await runEvidenceExpiryJob(
        { tenantId: t.tenantId, requestId: null, triggeredBy: null },
        later,
      ),
    ).toEqual({ expired: 0, controls_reopened: 0 });
  });

  it("never touches another tenant's evidence", async () => {
    const ev = await submit();
    await scanClean(ev.file_object_id!);
    await withTenant(ctxA, (db) =>
      reviewEvidence(
        db,
        ctxA,
        reviewer(),
        ev.id,
        { decision: 'APPROVED', rationale: 'ok', valid_until: '2027-02-01T00:00:00.000Z' },
        NOW,
      ),
    );
    expect(
      await withTenant(ctxB, (db) =>
        expireEvidence(db, ctxB, new Date('2028-01-01T00:00:00.000Z')),
      ),
    ).toEqual({ expired: 0, controls_reopened: 0 });
    expect((await withTenant(ctxA, (db) => getEvidence(db, ev.id))).status).toBe('ACCEPTED');
  });
});

describe('download and isolation', () => {
  it('issues a signed URL only for a CLEAN file, and audits it', async () => {
    const ev = await submit();
    await expectCode(
      withTenant(ctxA, (db) => createDownloadUrl(db, ctxA, storage, ev.id)),
      'file_not_ready',
    );
    await scanClean(ev.file_object_id!);
    const out = await withTenant(ctxA, (db) => createDownloadUrl(db, ctxA, storage, ev.id));
    expect(out.expires_in).toBe(300);
    expect(out.url).toContain(`/${storage.buckets.evidence}/t/${A.tenantId}/evidence/`);
    const audit = await withTenant(ctxA, (db) =>
      db.auditEvent.findFirst({ where: { targetId: ev.id, action: 'evidence.downloaded' } }),
    );
    expect(audit).not.toBeNull();
    const noFile = await withTenant(ctxA, (db) =>
      createEvidence(
        db,
        ctxA,
        submitter(),
        storage,
        {
          title: 'n',
          source: 's',
          evidence_type: 'ATTESTATION',
          collected_at: '2027-01-04T00:00:00.000Z',
          links: [],
        },
        NOW,
      ),
    );
    await expectCode(
      withTenant(ctxA, (db) => createDownloadUrl(db, ctxA, storage, noFile.id)),
      'invalid_state',
    );
  });

  it("another tenant cannot read, link, review or download this tenant's evidence", async () => {
    const ev = await submit();
    await scanClean(ev.file_object_id!);
    await expectCode(
      withTenant(ctxB, (db) => getEvidence(db, ev.id)),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) => createDownloadUrl(db, ctxB, storage, ev.id)),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) =>
        reviewEvidence(
          db,
          ctxB,
          { userId: B.adminUserId },
          ev.id,
          { decision: 'APPROVED', rationale: 'x' },
          NOW,
        ),
      ),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) =>
        recordScanResult(db, ctxB, storage, ev.file_object_id!, 'CLEAN', NOW),
      ),
      'not_found',
    );
    expect(
      (await withTenant(ctxB, (db) => listEvidence(db, { cursor: null, limit: 100 }))).data.map(
        (e) => e.id,
      ),
    ).not.toContain(ev.id);
  });

  it('audit rows hold ids, enum values and counts only', async () => {
    const events = await withTenant(ctxA, (db) =>
      db.auditEvent.findMany({
        where: { action: { startsWith: 'evidence.' } },
        select: { metadata: true },
      }),
    );
    expect(events.length).toBeGreaterThan(0);
    expect(JSON.stringify(events)).not.toMatch(
      /Access policy|policy\.pdf|policies\.example|Control note|Matches the control/,
    );
  });
});

describe('route permissions', () => {
  const routes = createGovernanceRoutes({ storage: () => storage }).filter((r) =>
    r.path.startsWith('/api/v1/evidence'),
  );
  const find = (method: string, path: string) =>
    routes.find((r) => r.method === method && r.path === path)!;

  function ctxFor(role: MembershipRole, userId: string) {
    return {
      kind: 'tenant' as const,
      requestId: randomUUID(),
      session: {
        userId,
        sessionId: randomUUID(),
        sessionToken: 't',
        email: 'x@example.test',
        emailVerified: true,
        twoFactorEnabled: true,
        mfa: true,
        activeTenantId: A.tenantId,
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 3_600_000),
      },
      db: ctxA,
      tenantId: A.tenantId,
      userId,
      membershipId: randomUUID(),
      role,
      scopes: role === 'AUDITOR' ? [{ type: 'AUDIT' as const, value: randomUUID() }] : [],
      tenantStatus: 'ACTIVE' as const,
      billing: billingWith(['module.evidence']),
      support: null,
      mfa: true,
    };
  }
  type Handler = (a: unknown) => Promise<{ status?: number; body: unknown }>;
  const call = (
    r: { handler: unknown },
    ctx: unknown,
    params: Record<string, string> = {},
    body?: unknown,
  ) =>
    (r.handler as Handler)({
      ctx,
      params,
      body,
      query: new URLSearchParams(),
      request: new Request('http://localhost/x', { headers: { 'idempotency-key': randomUUID() } }),
    });

  it('declares tenant auth and the evidence module on every route', () => {
    expect(routes).toHaveLength(7);
    for (const r of routes) {
      expect(r.auth).toBe('tenant');
      expect('permission' in r && r.permission.module).toBe('evidence');
    }
  });

  it('only approvers can review: consultants and auditors cannot', () => {
    const allowed = (role: MembershipRole) =>
      can(ctxFor(role, randomUUID()), 'approve', { module: 'evidence' }).allowed;
    expect(allowed('PRIVACY_OFFICER')).toBe(true);
    expect(allowed('CLIENT_ADMIN')).toBe(true);
    expect(allowed('CONSULTANT')).toBe(false);
    expect(allowed('AUDITOR')).toBe(false);
    expect(allowed('DEPARTMENT_OWNER')).toBe(false);
  });

  it('the review handler refuses a consultant and the submitter, and allows an officer', async () => {
    const ev = await submit();
    await scanClean(ev.file_object_id!);
    const review = find('POST', '/api/v1/evidence/:id/review');
    const body = { decision: 'APPROVED', rationale: 'ok', valid_until: FUTURE };
    await expect(
      call(review, ctxFor('CONSULTANT', reviewerId), { id: ev.id }, body),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      call(review, ctxFor('CLIENT_ADMIN', A.adminUserId), { id: ev.id }, body),
    ).rejects.toMatchObject({ status: 403, code: 'separation_of_duties' });
    await expect(
      call(review, ctxFor('PRIVACY_OFFICER', reviewerId), { id: ev.id }, body),
    ).resolves.toMatchObject({ body: { status: 'ACCEPTED' } });
  });

  it('a department owner sees only evidence they submitted', async () => {
    const mine = await withTenant(ctxA, (db) =>
      createEvidence(
        db,
        ctxA,
        { userId: deptOwnerId },
        storage,
        {
          title: 'Mine',
          source: 's',
          evidence_type: 'ATTESTATION',
          collected_at: '2027-01-04T00:00:00.000Z',
          links: [],
        },
        NOW,
      ),
    );
    const other = await submit();
    const read = find('GET', '/api/v1/evidence/:id');
    await expect(
      call(read, ctxFor('DEPARTMENT_OWNER', deptOwnerId), { id: mine.id }),
    ).resolves.toMatchObject({ body: { id: mine.id } });
    await expect(
      call(read, ctxFor('DEPARTMENT_OWNER', deptOwnerId), { id: other.id }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('a non-UUID id and another tenant return 404', async () => {
    const read = find('GET', '/api/v1/evidence/:id');
    await expect(
      call(read, ctxFor('CLIENT_ADMIN', A.adminUserId), { id: 'nope' }),
    ).rejects.toMatchObject({ status: 404 });
    const ev = await submit();
    const ctxBRequest = {
      ...ctxFor('CLIENT_ADMIN', B.adminUserId),
      db: ctxB,
      tenantId: B.tenantId,
    };
    await expect(call(read, ctxBRequest, { id: ev.id })).rejects.toMatchObject({ status: 404 });
  });
});
