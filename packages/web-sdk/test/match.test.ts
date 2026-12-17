import { describe, expect, it } from 'vitest';
import { isReservedCookie, matchCookie, matchScript } from '../src/match.js';

const base = 'https://shop.example.test/page';

describe('tracker matching (mirrors the packages/consent tracker-pattern rules)', () => {
  it('cookie: exact name or trailing-star prefix', () => {
    expect(matchCookie('_ga', '_ga')).toBe(true);
    expect(matchCookie('_ga', '_ga_X')).toBe(false);
    expect(matchCookie('_ga*', '_ga_X1')).toBe(true);
    expect(matchCookie('_ga*', 'x_ga')).toBe(false);
    expect(isReservedCookie('dpdp_sid')).toBe(true);
    expect(isReservedCookie('DPDP_x')).toBe(true);
    expect(isReservedCookie('_ga')).toBe(false);
  });

  it('script: host must be equal; path is a prefix; query and fragment are ignored', () => {
    expect(matchScript('cdn.example.test', 'https://cdn.example.test/a/b.js?x=1#f', base)).toBe(
      true,
    );
    expect(
      matchScript('https://cdn.example.test/a/', 'https://cdn.example.test/a/b.js', base),
    ).toBe(true);
    expect(matchScript('cdn.example.test/a/', 'https://cdn.example.test/b.js', base)).toBe(false);
    expect(matchScript('cdn.example.test', 'https://cdn.example.test.evil.test/a.js', base)).toBe(
      false,
    );
    expect(matchScript('cdn.example.test', 'https://evil.test/cdn.example.test/a.js', base)).toBe(
      false,
    );
    expect(matchScript('CDN.example.test', 'https://cdn.EXAMPLE.test/a.js', base)).toBe(true);
    expect(matchScript('cdn.example.test', '//cdn.example.test/a.js', base)).toBe(true);
    expect(matchScript('localhost:4010/tags/', 'http://localhost:4010/tags/pixel.js', base)).toBe(
      true,
    );
    expect(matchScript('cdn.example.test', 'http://[', base)).toBe(false);
  });
});
