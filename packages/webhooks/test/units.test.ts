/** Pure units: the SSRF address table and the signature recipe receivers follow. */
import { describe, expect, it } from 'vitest';
import {
  SsrfError,
  isBlockedAddress,
  signBody,
  signatureHeader,
  verifySignature,
  vetWebhookUrl,
  type Resolver,
} from '../src/index.js';

describe('isBlockedAddress', () => {
  it.each([
    '0.0.0.0',
    '10.0.0.1',
    '100.64.0.1',
    '100.127.255.254',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '198.18.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '::127.0.0.1',
    '::a00:1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '::ffff:169.254.169.254',
    'fe80::1',
    'fd00::1',
    'fc00::1',
    'ff02::1',
    '64:ff9b::7f00:1',
    '2002:7f00:1::1',
    'not-an-ip',
  ])('blocks %s', (address) => expect(isBlockedAddress(address)).toBe(true));

  it.each([
    '8.8.8.8',
    '1.1.1.1',
    '100.63.255.255',
    '172.15.0.1',
    '172.32.0.1',
    '2606:4700:4700::1111',
  ])('allows %s', (address) => expect(isBlockedAddress(address)).toBe(false));
});

describe('vetWebhookUrl', () => {
  const resolver: Resolver = async (host) =>
    host === 'ok.example.test'
      ? [{ address: '8.8.8.8', family: 4 }]
      : host === 'rebind.example.test'
        ? [{ address: '127.0.0.1', family: 4 }]
        : Promise.reject(new Error('ENOTFOUND'));
  const code = (url: string) =>
    vetWebhookUrl(url, resolver).then(
      () => 'ok',
      (e: unknown) => (e instanceof SsrfError ? e.code : 'other'),
    );

  it('accepts a public https host and returns the vetted address', async () => {
    const t = await vetWebhookUrl('https://ok.example.test/hook?x=1', resolver);
    expect(t.address.address).toBe('8.8.8.8');
  });

  it.each([
    ['http://ok.example.test/', 'not_https'],
    ['ftp://ok.example.test/', 'not_https'],
    ['https://user:pw@ok.example.test/', 'invalid_url'],
    ['not a url', 'invalid_url'],
    ['https://localhost/', 'blocked_address'],
    ['https://LOCALHOST./', 'blocked_address'],
    ['https://api.localhost/', 'blocked_address'],
    ['https://127.0.0.1/', 'blocked_address'],
    ['https://2130706433/', 'blocked_address'],
    ['https://0x7f.1/', 'blocked_address'],
    ['https://169.254.169.254/latest/meta-data/', 'blocked_address'],
    ['https://[::1]/', 'blocked_address'],
    ['https://[::ffff:127.0.0.1]/', 'blocked_address'],
    ['https://rebind.example.test/', 'blocked_address'],
    ['https://nowhere.example.test/', 'unresolvable'],
  ])('refuses %s', async (url, expected) => expect(await code(url)).toBe(expected));
});

describe('signatures', () => {
  const body = '{"id":"e1"}';
  const now = 1_800_000_000;

  it('verifies, rejects a changed body, a wrong secret and an old timestamp', () => {
    const header = signatureHeader(['s1'], now, body);
    expect(header).toMatch(/^v1=[0-9a-f]{64}$/);
    expect(verifySignature('s1', header, String(now), body, now)).toBe(true);
    expect(verifySignature('s1', header, String(now), body + ' ', now)).toBe(false);
    expect(verifySignature('s2', header, String(now), body, now)).toBe(false);
    expect(verifySignature('s1', header, String(now), body, now + 301)).toBe(false);
    expect(verifySignature('s1', header, String(now), body, now - 301)).toBe(false);
    expect(verifySignature('s1', header, String(now), body, now + 299)).toBe(true);
  });

  it('a second v1= lets either secret verify during rotation', () => {
    const header = signatureHeader(['new', 'old'], now, body);
    expect(header.split(',')).toHaveLength(2);
    expect(verifySignature('new', header, String(now), body, now)).toBe(true);
    expect(verifySignature('old', header, String(now), body, now)).toBe(true);
    expect(signBody('new', now, body)).not.toBe(signBody('old', now, body));
  });
});
