/**
 * A password or one-time code never goes into a URL. If the page's script has not started, the browser
 * submits a form itself, with the form's method: a form without method="post" would put every field in
 * the query string (and so in server logs and the browser history). Each form that holds a password, a
 * one-time code or the address a code is sent to must therefore say method="post".
 *
 * Two checks: the forms as they render first (server HTML, what a browser without script has), and a
 * scan of the source for every <form> in a file with a password or one-time-code field, which also
 * covers the forms shown only after a first step (the sign-in code, the MFA confirmation, the portal code).
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../src/i18n/client';
import { SOURCE_LOCALE, messagesFor } from '../src/i18n/config';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

const { SignInForm } = await import('../src/app/(auth)/sign-in/sign-in-form');
const { SignUpForm } = await import('../src/app/(auth)/sign-up/sign-up-form');
const { MfaSetup } = await import('../src/app/(onboarding)/mfa/setup/mfa-setup');
const { MfaVerifyForm } = await import('../src/app/(onboarding)/mfa/verify/mfa-verify-form');
const { VerifyForm } = await import('../src/app/p/[slug]/verify/verify-form');

const render = (node: ReactNode) =>
  renderToStaticMarkup(
    <I18nProvider locale={SOURCE_LOCALE} messages={messagesFor(SOURCE_LOCALE)}>
      {node}
    </I18nProvider>,
  );

const formTags = (html: string) => html.match(/<form\b[^>]*>/g) ?? [];

describe('forms with a password or a one-time code, as first rendered', () => {
  const cases: [string, ReactNode, RegExp][] = [
    ['sign-in', <SignInForm next={null} />, /type="password"/],
    ['sign-up', <SignUpForm next={null} />, /type="password"/],
    ['MFA setup (password step)', <MfaSetup />, /type="password"/],
    ['MFA verify', <MfaVerifyForm />, /autoComplete="one-time-code"|autocomplete="one-time-code"/],
    [
      'privacy centre verification (email step)',
      <VerifyForm slug="synthetic-centre" initialPurpose="manage_consent" />,
      /type="email"/,
    ],
  ];

  it.each(cases)('%s posts', (_name, node, field) => {
    const html = render(node);
    expect(html).toMatch(field);
    const forms = formTags(html);
    expect(forms).toHaveLength(1);
    for (const tag of forms) expect(tag).toMatch(/\smethod="post"/);
  });
});

// ---- Source scan --------------------------------------------------------------------------------

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');

function tsxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return tsxFiles(full);
    return entry.name.endsWith('.tsx') ? [full] : [];
  });
}

/** Each JSX `<form ...>` opening tag in the source, read up to its closing `>` outside braces and quotes. */
function jsxFormTags(source: string): string[] {
  const tags: string[] = [];
  const start = /<form(?=[\s>])/g;
  for (let m = start.exec(source); m; m = start.exec(source)) {
    let depth = 0;
    let quote: string | null = null;
    let i = m.index + 5;
    for (; i < source.length; i++) {
      const c = source[i]!;
      if (quote) {
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'" || c === '`') quote = c;
      else if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) break;
    }
    tags.push(source.slice(m.index, i + 1));
  }
  return tags;
}

const SECRET_FIELD = /type="password"|autoComplete="one-time-code"/;

describe('every <form> in a file with a password or one-time-code field', () => {
  const files = tsxFiles(src)
    .map((file) => ({ file: path.relative(src, file), source: readFileSync(file, 'utf8') }))
    .filter(({ source }) => SECRET_FIELD.test(source));

  it('finds the known forms (so the scan cannot pass by finding nothing)', () => {
    const names = files.map((f) => f.file.split(path.sep).join('/'));
    expect(names).toEqual(
      expect.arrayContaining([
        'app/(auth)/sign-in/sign-in-form.tsx',
        'app/(auth)/sign-up/sign-up-form.tsx',
        'app/(onboarding)/mfa/setup/mfa-setup.tsx',
        'app/(onboarding)/mfa/verify/mfa-verify-form.tsx',
        'app/p/[slug]/verify/verify-form.tsx',
      ]),
    );
    // sign-in 2, sign-up 1, MFA setup 2, MFA verify 1, privacy centre verification 2
    expect(files.flatMap((f) => jsxFormTags(f.source)).length).toBeGreaterThanOrEqual(8);
  });

  it('says method="post" and keeps its client-side submit handler', () => {
    for (const { file, source } of files) {
      for (const tag of jsxFormTags(source)) {
        expect(tag, file).toMatch(/\smethod="post"/);
        expect(tag, file).toMatch(/\sonSubmit=\{/);
        expect(tag, `${file}: no action that could point elsewhere`).not.toMatch(/\saction=/);
      }
    }
  });
});
