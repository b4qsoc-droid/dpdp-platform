import { randomBytes } from 'node:crypto';
import { LookupHasher } from '@dpdp/crypto';
import { describe, expect, it } from 'vitest';
import { parseImportCsv, validateImportRows } from '../src/import-csv.js';
import { SDK_TOKEN_TTL_SECONDS, signSdkToken, verifySdkToken } from '../src/sdk-token.js';
import { decide } from '../src/validate.js';

const BOM = String.fromCharCode(0xfeff);
const hasher = new LookupHasher(randomBytes(32));
const ids = {
  application_id: '0190d1c0-0000-7000-8000-000000000001',
  tenant_id: '0190d1c0-0000-7000-8000-000000000002',
  origin: 'https://shop.example.test',
  notice_version_id: '0190d1c0-0000-7000-8000-000000000003',
  sub: null,
};

describe('sdk token', () => {
  it('round-trips, expires after 15 minutes and is bound to the key', () => {
    const now = 1_800_000_000_000;
    const { token } = signSdkToken(hasher, ids, now);
    expect(verifySdkToken(hasher, token, now + 1000)).toMatchObject(ids);
    expect(verifySdkToken(hasher, token, now + SDK_TOKEN_TTL_SECONDS * 1000)).toBeNull();
    expect(verifySdkToken(new LookupHasher(randomBytes(32)), token, now)).toBeNull();
  });

  it('rejects tampering, junk and a lifetime longer than 15 minutes', () => {
    const now = Date.now();
    const { token } = signSdkToken(hasher, ids, now);
    const [body, sig] = token.split('.') as [string, string];
    for (const bad of ['', 'x', `${body}`, `${body}.${sig}.x`, `${body}x.${sig}`, `.${sig}`]) {
      expect(verifySdkToken(hasher, bad, now), bad).toBeNull();
    }
    // Correctly signed, but claims 2 hours: refused even though the signature is genuine.
    const long = Buffer.from(
      JSON.stringify({ ...ids, exp: Math.floor(now / 1000) + 7200, jti: ids.tenant_id }),
    ).toString('base64url');
    expect(verifySdkToken(hasher, `${long}.${hasher.hash('sdk-token', long)}`, now)).toBeNull();
  });
});

describe('processing decision table', () => {
  const base = { purposeStatus: 'ACTIVE', approvedGround: 'CONSENT', state: null } as const;
  it.each([
    [{ ...base, state: 'GRANTED' }, 'ALLOW', 'CONSENT_GRANTED'],
    [{ ...base, state: 'WITHDRAWN' }, 'DENY', 'CONSENT_WITHDRAWN'],
    [{ ...base, state: 'DECLINED' }, 'DENY', 'CONSENT_DECLINED'],
    [base, 'DENY', 'NO_CONSENT'],
    [{ ...base, purposeStatus: 'RETIRED', state: 'GRANTED' }, 'DENY', 'PURPOSE_RETIRED'],
    [{ ...base, approvedGround: 'LEGITIMATE_USE' }, 'ALLOW', 'LEGITIMATE_USE_APPROVED'],
    [{ ...base, approvedGround: null, state: 'GRANTED' }, 'REVIEW', 'NO_APPROVED_PURPOSE_VERSION'],
  ] as const)('%j', (input, result, reason) => {
    expect(decide(input)).toEqual({ result, reason });
  });
});

describe('legacy CSV', () => {
  const header = 'subject_ref,ref_type,purpose_key,purpose_version,decision,occurred_at';
  it('parses quotes, CRLF, BOM and blank lines', () => {
    const rows = parseImportCsv(
      `${BOM}${header}\r\n"a,b",X_REF,p,1,GRANTED,2024-01-01T00:00:00Z\r\n\r\n"say ""hi""",X_REF,p,1,DECLINED,2024-01-01T00:00:00Z\r\n`,
    );
    expect(rows.map((r) => r[0])).toEqual(['a,b', 'say "hi"']);
  });
  it('refuses a wrong header, an empty file and more than 10,000 rows', () => {
    const code = (text: string) => {
      try {
        parseImportCsv(text);
      } catch (e) {
        return (e as { code: string }).code;
      }
      return null;
    };
    expect(code('a,b')).toBe('bad_header');
    expect(code('')).toBe('empty');
    expect(code(`${header}\n"x`)).toBe('unterminated_quote');
    expect(code(`${header}${'\nx,X_REF,p,1,GRANTED,2024-01-01T00:00:00Z'.repeat(10_001)}`)).toBe(
      'too_many_rows',
    );
  });
  it('reports row numbers and codes, never values', () => {
    const catalog = {
      get: (k: string) =>
        k === 'p'
          ? {
              id: 'pid',
              versions: new Map([
                [1, { id: 'vid', status: 'APPROVED' }],
                [2, { id: 'v2', status: 'DRAFT' }],
              ]),
            }
          : undefined,
    };
    const { valid, errors } = validateImportRows(
      [
        ['s', 'X_REF', 'p', '1', 'GRANTED', '2024-01-01T00:00:00Z'],
        ['s', 'X_REF', 'p', '2', 'GRANTED', '2024-01-01T00:00:00Z'],
      ],
      catalog,
    );
    expect(valid).toHaveLength(1);
    expect(errors).toEqual([{ row: 2, code: 'PURPOSE_VERSION_NOT_APPROVED' }]);
  });
  it('refuses the reserved anon_ prefix on every row (a known id can never pass as anonymous)', () => {
    const catalog = {
      get: () => ({ id: 'pid', versions: new Map([[1, { id: 'vid', status: 'APPROVED' }]]) }),
    };
    const row = (ref: string) => [ref, 'X_REF', 'p', '1', 'GRANTED', '2024-01-01T00:00:00Z'];
    const { valid, errors } = validateImportRows(
      [row('anon_' + 'a'.repeat(32)), row('anon_x'), row('user-1')],
      catalog,
    );
    expect(valid.map((v) => v.row)).toEqual([3]);
    expect(errors).toEqual([
      { row: 1, code: 'RESERVED_SUBJECT_REF' },
      { row: 2, code: 'RESERVED_SUBJECT_REF' },
    ]);
  });
});
