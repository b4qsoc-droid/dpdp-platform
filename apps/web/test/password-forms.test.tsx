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
const { ForgotPasswordForm, ForgotPasswordSent, requestOutcome } =
  await import('../src/app/(auth)/forgot-password/forgot-password-form');
const { ResetPasswordForm, resetOutcome } =
  await import('../src/app/(auth)/reset-password/reset-password-form');
const messages = messagesFor(SOURCE_LOCALE) as Record<string, Record<string, string>>;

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
    ['forgot password (email)', <ForgotPasswordForm />, /type="email"/],
    ['reset password', <ResetPasswordForm token="synthetic-reset-token" />, /type="password"/],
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
        'app/(auth)/reset-password/reset-password-form.tsx',
        'app/(onboarding)/mfa/setup/mfa-setup.tsx',
        'app/(onboarding)/mfa/verify/mfa-verify-form.tsx',
        'app/p/[slug]/verify/verify-form.tsx',
      ]),
    );
    // sign-in 2, sign-up 1, reset password 1, MFA setup 2, MFA verify 1, privacy centre verification 2
    expect(files.flatMap((f) => jsxFormTags(f.source)).length).toBeGreaterThanOrEqual(9);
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

// ---- Password reset ------------------------------------------------------------------------------

describe('forgot password: one neutral answer', () => {
  it('treats every accepted request alike, whatever the body says', () => {
    // Better Auth's body for an unknown address and for a real account (the same today); neither is read.
    for (const data of [
      {
        status: true,
        message: 'If this email exists in our system, check your email for the reset link',
      },
      { status: true },
      null,
    ]) {
      const result = { ok: true, data };
      expect(requestOutcome(result)).toBe('sent');
    }
    expect(requestOutcome({ ok: false })).toBe('error');
  });

  it('shows exactly the neutral catalogue message, which names no account', () => {
    const html = render(<ForgotPasswordSent />);
    const neutral = messages.forgotPassword!.sent!;
    expect(neutral).toMatch(/^If an account exists for that address, we have sent a link/);
    expect(html).toContain(neutral);
    expect(html).not.toMatch(/@|no account|not found|does not exist/i);
  });

  it('renders one email field and no password field', () => {
    const html = render(<ForgotPasswordForm />);
    expect(html.match(/<input\b/g)).toHaveLength(1);
    expect(html).not.toMatch(/type="password"/);
  });
});

describe('reset password form', () => {
  it('maps Better Auth answers: invalid, used and expired tokens all read as an invalid link', () => {
    expect(resetOutcome({ ok: true, code: null })).toBe('done');
    expect(resetOutcome({ ok: false, code: 'INVALID_TOKEN' })).toBe('invalid_link');
    expect(resetOutcome({ ok: false, code: 'USER_NOT_FOUND' })).toBe('invalid_link');
    expect(resetOutcome({ ok: false, code: 'PASSWORD_TOO_SHORT' })).toBe('password_length');
    expect(resetOutcome({ ok: false, code: 'PASSWORD_TOO_LONG' })).toBe('password_length');
    expect(resetOutcome({ ok: false, code: 'RATE_LIMITED' })).toBe('error');
  });

  it('applies the sign-up password rule to both fields and never renders the token', () => {
    const token = 'synthetic-reset-token-0123456789';
    const html = render(<ResetPasswordForm token={token} />);
    const inputs = html.match(/<input\b[^>]*>/g) ?? [];
    expect(inputs).toHaveLength(2);
    for (const input of inputs) {
      expect(input).toMatch(/type="password"/);
      expect(input).toMatch(/minLength="12"|minlength="12"/);
      expect(input).toMatch(/maxLength="128"|maxlength="128"/);
    }
    expect(html).not.toContain(token);
    expect(html).not.toMatch(/<a\b/);
  });

  it('without a token shows the invalid-link message and a way to ask for a new link, no form', () => {
    const html = render(<ResetPasswordForm token={null} />);
    expect(formTags(html)).toHaveLength(0);
    expect(html).toContain(messages.resetPassword!.invalidLink!);
    expect(html).toContain('href="/forgot-password"');
  });
});
