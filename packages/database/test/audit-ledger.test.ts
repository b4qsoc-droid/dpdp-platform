import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  AuditMetadataError,
  assertSafeAuditMetadata,
  withTenant,
  writeAuditEvent,
  type TenantContext,
} from '../src/index.js';
import { mintTenantContext } from '../src/internal.js';
import {
  AUDIT_SAFE_SUFFIX_LENGTH,
  auditSafeSuffix,
  createOwnerClient,
  seedMembership,
  seedTenant,
  seedUser,
  type OwnerClient,
} from '../test-support/index.js';

let owner: OwnerClient;
let ctxA: TenantContext;
let ctxB: TenantContext;

function ctxFor(tenantId: string, userId: string) {
  return mintTenantContext({
    tenantId,
    userId,
    actorType: 'USER',
    actorId: userId,
    source: 'session',
    requestId: randomUUID(),
    ipHash: 'a'.repeat(64),
    userAgentHash: null,
  });
}

beforeAll(async () => {
  owner = createOwnerClient(inject('dbUrls').owner);
  const ua = await seedUser(owner);
  const ub = await seedUser(owner);
  const ta = await seedTenant(owner, ua.id);
  const tb = await seedTenant(owner, ub.id);
  await seedMembership(owner, ta.id, ua.id, 'CLIENT_ADMIN');
  await seedMembership(owner, tb.id, ub.id, 'CLIENT_ADMIN');
  ctxA = ctxFor(ta.id, ua.id);
  ctxB = ctxFor(tb.id, ub.id);
});

afterAll(async () => {
  await owner.$disconnect();
});

describe('writeAuditEvent', () => {
  it('appends hash-chained events that verify', async () => {
    const target = randomUUID();
    const [e1, e2] = await withTenant(ctxA, async (db) => [
      await writeAuditEvent(db, ctxA, {
        action: 'membership.revoked',
        targetType: 'membership',
        targetId: target,
        metadata: { role: 'AUDITOR' },
      }),
      await writeAuditEvent(db, ctxA, { action: 'session.tenant_selected' }),
    ]);
    expect(e2!.seq).toBe(e1!.seq + 1n);
    const [check] = await withTenant(
      ctxA,
      (db) =>
        db.$queryRaw<
          { ok: boolean; checked: bigint }[]
        >`SELECT * FROM app_verify_audit_chain(${ctxA.tenantId}::uuid)`,
    );
    expect(check).toMatchObject({ ok: true, checked: 2n });
  });

  it('cannot write into another tenant (context of B, transaction of A)', async () => {
    await expect(
      withTenant(ctxA, (db) => writeAuditEvent(db, ctxB, { action: 'x.y' })),
    ).rejects.toThrow(/row-level security|violates/i);
  });

  it('is append-only for the application role', async () => {
    await expect(
      withTenant(ctxA, (db) => db.auditEvent.updateMany({ data: { action: 'tampered.x' } })),
    ).rejects.toThrow(/permission denied/i);
    await expect(withTenant(ctxA, (db) => db.auditEvent.deleteMany())).rejects.toThrow(
      /permission denied/i,
    );
  });
});

describe('audit metadata guard (hash-chained rows must not hold personal data)', () => {
  it.each([
    ['email', { contact: 'someone@example.test' }],
    ['free text', { note: 'Called the customer back' }],
    ['phone-like digits', { ref: '9876543210' }],
    ['large number', { value: 9876543210 }],
    ['nested object', { user: { id: 'x' } }],
    ['array', { ids: ['a'] }],
    ['bad key', { 'user email': 'x' }],
  ])('rejects %s', (_name, metadata) => {
    expect(() => assertSafeAuditMetadata(metadata)).toThrow(AuditMetadataError);
  });

  it('accepts ids, enum values, counts, booleans and timestamps', () => {
    expect(() =>
      assertSafeAuditMetadata({
        membershipId: randomUUID(),
        fromRole: 'PRIVACY_OFFICER',
        count: 3,
        mfa: true,
        at: '2026-12-17T08:00:00.000Z',
        version: 'v1.2',
        none: null,
      }),
    ).not.toThrow();
  });

  // Regression: test plan codes built from random hex (`TRIAL-${randomBytes(4).toString('hex')}`) hit
  // the long-digit rule about 1 run in 20, and POST /api/v1/tenants failed with a 500.
  it('rejects a plan code with 7 or more consecutive digits and accepts a letters-only one', () => {
    expect(() => assertSafeAuditMetadata({ planCode: 'TRIAL-48213907' })).toThrow(
      /metadata\.planCode: long digit sequences are not allowed/,
    );
    expect(() => assertSafeAuditMetadata({ planCode: 'TRIAL-abcdefgh' })).not.toThrow();
  });

  it('rejects bad action and target formats', async () => {
    await expect(
      withTenant(ctxA, (db) => writeAuditEvent(db, ctxA, { action: 'Revoked membership' })),
    ).rejects.toThrow(AuditMetadataError);
    await expect(
      withTenant(ctxA, (db) =>
        writeAuditEvent(db, ctxA, { action: 'a.b', targetId: 'user@example.test' }),
      ),
    ).rejects.toThrow(AuditMetadataError);
  });
});

describe('auditSafeSuffix (test helper for values that reach audit metadata)', () => {
  it('never produces 7 consecutive digits: always 8 letters a-z, and passes the audit guard', () => {
    // A random-hex generator would fail this about 5% of the time per sample; 10,000 samples make a
    // regression to hex (or to anything with digits) fail every run.
    const seen = new Set<string>();
    for (let i = 0; i < 10_000; i++) {
      const s = auditSafeSuffix();
      expect(s).toMatch(new RegExp(`^[a-z]{${AUDIT_SAFE_SUFFIX_LENGTH}}$`));
      expect(s).not.toMatch(/\d{7,}/);
      seen.add(s);
    }
    expect(AUDIT_SAFE_SUFFIX_LENGTH).toBe(8);
    expect(seen.size).toBeGreaterThan(9_990); // 26^8 values: collisions are vanishingly rare
    expect(() =>
      assertSafeAuditMetadata({
        planCode: `TRIAL-${auditSafeSuffix()}`,
        version: auditSafeSuffix(),
      }),
    ).not.toThrow();
  });
});

/**
 * Item 5 check, pinned as a test: the hash functions may only read the columns below.
 * All are ids, enum values, timestamps, pseudonymous hashes, or the guarded metadata JSON.
 * If a migration adds a column to a hash, this test fails and forces a privacy review.
 */
describe('hash chain inputs (erasure-safe allowlist)', () => {
  const expected: Record<string, string[]> = {
    app_audit_event_hash: [
      'action',
      'actor_id',
      'actor_type',
      'id',
      'ip_hash',
      'metadata',
      'occurred_at',
      'prev_hash',
      'request_id',
      'seq',
      'target_id',
      'target_type',
      'tenant_id',
      'user_agent_hash',
    ],
    app_consent_event_hash: [
      'actor_id',
      'actor_type',
      'application_id',
      'decision',
      'id',
      'idempotency_key',
      'import_batch_id',
      'ip_hash',
      'notice_version_id',
      'occurred_at',
      'prev_hash',
      'purpose_id',
      'purpose_version_id',
      'receipt_id',
      'recorded_at',
      'seq',
      'source',
      'subject_id',
      'tenant_id',
      'user_agent_hash',
    ],
    app_platform_audit_event_hash: [
      'action',
      'actor_id',
      'actor_type',
      'id',
      'ip_hash',
      'metadata',
      'occurred_at',
      'prev_hash',
      'request_id',
      'seq',
      'target_id',
      'target_type',
      'tenant_ref',
    ],
  };

  it.each(Object.keys(expected))('%s reads only allowlisted columns', async (fn) => {
    const rows = await owner.$queryRaw<
      { def: string }[]
    >`SELECT pg_get_functiondef(${fn}::regproc) AS def`;
    const body = rows[0]!.def;
    const columns = [...new Set([...body.matchAll(/\be\.([a-z_]+)/g)].map((m) => m[1]!))].sort();
    expect(columns).toEqual(expected[fn]!.slice().sort());
  });

  it('consent subjects are referenced by pseudonymous id only (no name/email/phone columns on subjects)', async () => {
    const cols = await owner.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns WHERE table_name = 'subjects' ORDER BY 1`;
    const names = cols.map((c) => c.column_name);
    expect(
      names.some(
        (n) =>
          /name|email|phone|mobile|address/.test(n) && !n.endsWith('_hash') && !n.endsWith('_enc'),
      ),
    ).toBe(false);
  });
});
