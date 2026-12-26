import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { build } from 'vite';
import { describe, expect, it } from 'vitest';

/** Bytes shipped at /sdk/v1/sdk.js are pinned by customers (SRI) and cached for a year: they must not change. */
const pinned = readFileSync('test/v1.sha384', 'utf8').trim();

describe('the v1 SDK bundle is immutable', () => {
  it('builds to the pinned sha384', async () => {
    const out = (await build({
      root: process.cwd(),
      logLevel: 'silent',
      build: { write: false },
    })) as
      | { output: { fileName: string; code: string }[] }[]
      | { output: { fileName: string; code: string }[] };
    const chunks = (Array.isArray(out) ? out : [out]).flatMap((o) => o.output);
    const code = chunks.find((c) => c.fileName === 'sdk.js')!.code;
    const actual = `sha384-${createHash('sha384').update(code).digest('base64')}`;
    expect(
      actual,
      'the v1 SDK changed: ship it under /sdk/v2/ or confirm no customer pins v1 yet (then update test/v1.sha384 and say so in the PR)',
    ).toBe(pinned);
  });
});
