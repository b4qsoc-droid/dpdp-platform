import { randomBytes } from 'node:crypto';
import { sha256Hex } from '@dpdp/crypto';
import { describe, expect, it } from 'vitest';
import {
  DnsTxtDomainVerifier,
  MethodNotImplementedError,
  VerificationUnavailableError,
} from '../src/domain-verifier.js';
import { HostnameError, normaliseHostname } from '../src/hostname.js';
import {
  missingRequiredLinks,
  noticeContentHash,
  noticeContentSchema,
} from '../src/notice-content.js';
import { canonicalJson } from '../src/util.js';

describe('normaliseHostname', () => {
  it('lower-cases and trims', () => {
    expect(normaliseHostname('  WWW.Example.TEST. ', 'PRODUCTION')).toBe('www.example.test');
  });

  it.each([
    'https://a.example.test',
    'a.example.test:8443',
    'a.example.test/path',
    'a.example.test?x=1',
    'user@a.example.test',
    'a b.example.test',
    '-a.example.test',
    'a..example.test',
    '',
    '[::1]',
  ])('rejects %j in every environment', (input) => {
    expect(() => normaliseHostname(input, 'DEVELOPMENT')).toThrow(HostnameError);
  });

  it('refuses IP literals and localhost in PRODUCTION only', () => {
    for (const host of ['127.0.0.1', '10.0.0.5', 'localhost', 'app.localhost']) {
      expect(() => normaliseHostname(host, 'PRODUCTION'), host).toThrow(HostnameError);
      expect(normaliseHostname(host, 'DEVELOPMENT')).toBe(host);
    }
  });
});

describe('DnsTxtDomainVerifier', () => {
  const token = randomBytes(8).toString('hex');
  const tokenHash = sha256Hex(token);
  const verifier = (resolve: (n: string) => Promise<string[][]>) =>
    new DnsTxtDomainVerifier(resolve);

  it('accepts a matching record, also when the TXT value is split in chunks', async () => {
    let asked = '';
    const v = verifier(async (name) => {
      asked = name;
      return [['unrelated'], ['dpdp-verify=', token]];
    });
    expect(await v.check({ hostname: 'a.example.test', method: 'DNS_TXT', tokenHash })).toBe(true);
    expect(asked).toBe('_dpdp-verify.a.example.test');
  });

  it('rejects a wrong token, a missing record, and records without the prefix', async () => {
    const wrong = verifier(async () => [['dpdp-verify=nope']]);
    expect(await wrong.check({ hostname: 'a.example.test', method: 'DNS_TXT', tokenHash })).toBe(
      false,
    );
    const bare = verifier(async () => [[token]]);
    expect(await bare.check({ hostname: 'a.example.test', method: 'DNS_TXT', tokenHash })).toBe(
      false,
    );
    const none = verifier(async () => {
      throw Object.assign(new Error('x'), { code: 'ENODATA' });
    });
    expect(await none.check({ hostname: 'a.example.test', method: 'DNS_TXT', tokenHash })).toBe(
      false,
    );
  });

  it('reports a resolver outage as unavailable, never as verified or failed', async () => {
    const down = verifier(async () => {
      throw Object.assign(new Error('x'), { code: 'ETIMEOUT' });
    });
    await expect(
      down.check({ hostname: 'a.example.test', method: 'DNS_TXT', tokenHash }),
    ).rejects.toBeInstanceOf(VerificationUnavailableError);
  });

  it('does not implement HTTP_FILE and does not fake it', async () => {
    const v = verifier(async () => [[`dpdp-verify=${token}`]]);
    await expect(
      v.check({ hostname: 'a.example.test', method: 'HTTP_FILE', tokenHash }),
    ).rejects.toBeInstanceOf(MethodNotImplementedError);
  });
});

const link = (kind: string, href = 'https://example.test/x') => ({ label: 'Link', href, kind });
const section = (links: unknown[] = []) => ({ heading: 'H', paragraphs: ['P'], links });

describe('noticeContentSchema', () => {
  it('accepts https and relative links', () => {
    const ok = noticeContentSchema.safeParse({
      sections: [section([link('WITHDRAWAL', '/privacy/withdraw'), link('RIGHTS')])],
    });
    expect(ok.success).toBe(true);
  });

  it.each([
    ['javascript:', 'javascript:alert(1)'],
    ['data:', 'data:text/html;base64,AAAA'],
    ['http:', 'http://example.test/x'],
    ['protocol-relative', '//evil.example.test/x'],
    ['bare host', 'example.test/x'],
    ['backslash', '/\\evil.example.test'],
    ['whitespace', 'https://example.test/a b'],
  ])('refuses a %s link', (_name, href) => {
    expect(
      noticeContentSchema.safeParse({ sections: [section([link('OTHER', href)])] }).success,
    ).toBe(false);
  });

  it('refuses raw HTML in any string', () => {
    for (const bad of [
      { sections: [{ heading: '<b>x</b>', paragraphs: ['p'] }] },
      { sections: [{ heading: 'h', paragraphs: ['a <script>x</script>'] }] },
      { sections: [section([{ label: '<i>', href: '/x', kind: 'OTHER' }])] },
    ]) {
      expect(noticeContentSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('has no way to pre-select consent: unknown keys are refused', () => {
    for (const extra of ['default_checked', 'checked', 'preselected', 'html']) {
      expect(
        noticeContentSchema.safeParse({ sections: [{ ...section(), [extra]: true }] }).success,
      ).toBe(false);
      expect(noticeContentSchema.safeParse({ sections: [section()], [extra]: true }).success).toBe(
        false,
      );
    }
  });
});

describe('missingRequiredLinks', () => {
  const parse = (links: unknown[]) => noticeContentSchema.parse({ sections: [section(links)] });

  it('needs a withdrawal link and a rights or grievance link', () => {
    expect(missingRequiredLinks(parse([]))).toHaveLength(2);
    expect(missingRequiredLinks(parse([link('WITHDRAWAL')]))).toEqual(['rights or grievance link']);
    expect(missingRequiredLinks(parse([link('RIGHTS')]))).toEqual(['withdrawal link']);
    expect(missingRequiredLinks(parse([link('WITHDRAWAL'), link('GRIEVANCE')]))).toEqual([]);
    expect(missingRequiredLinks(parse([link('WITHDRAWAL'), link('BOARD')]))).toHaveLength(1);
  });
});

describe('canonicalJson / noticeContentHash', () => {
  it('ignores key order but not values', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: null } })).toBe(
      '{"a":{"c":null,"d":[2,{"y":2,"z":1}]},"b":1}',
    );
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
    expect(canonicalJson({ a: 1 })).not.toBe(canonicalJson({ a: 2 }));
  });

  it('hashes locale, title, content and purpose links; independent of purpose order', () => {
    const p1 = { purposeVersionId: 'a', isOptional: true, displayOrder: 0 };
    const p2 = { purposeVersionId: 'b', isOptional: false, displayOrder: 1 };
    const base = { locale: 'en-IN', title: 'T', content: { sections: [] }, purposes: [p1, p2] };
    const h = noticeContentHash(base);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(noticeContentHash({ ...base, purposes: [p2, p1] })).toBe(h);
    expect(noticeContentHash({ ...base, title: 'U' })).not.toBe(h);
    expect(noticeContentHash({ ...base, locale: 'hi' })).not.toBe(h);
    expect(noticeContentHash({ ...base, purposes: [{ ...p1, isOptional: false }, p2] })).not.toBe(
      h,
    );
  });
});
