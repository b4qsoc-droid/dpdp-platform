'use client';

import { Alert, Button, Input } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';

type SignInResponse = { twoFactorRedirect?: boolean };

export function SignInForm({ next }: { next: string | null }) {
  const t = useT();
  const router = useRouter();
  const [step, setStep] = useState<'password' | 'code'>('password');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function done() {
    router.push(next ?? '/');
    router.refresh();
  }

  async function onPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    const result = await send<SignInResponse>('POST', '/api/auth/sign-in/email', {
      email: String(form.get('email') ?? '').trim(),
      password: String(form.get('password') ?? ''),
      // Used if this attempt makes Better Auth send a fresh confirmation link (unconfirmed email).
      callbackURL: next
        ? `/sign-in?verified=1&next=${encodeURIComponent(next)}`
        : '/sign-in?verified=1',
    });
    setBusy(false);
    if (!result.ok) {
      setError(
        result.code === 'EMAIL_NOT_VERIFIED'
          ? t('signIn.confirmEmailFirst')
          : result.status === 401
            ? t('signIn.wrongCredentials')
            : describeError(t, result, t('signIn.failed')),
      );
      return;
    }
    if (result.data?.twoFactorRedirect) setStep('code');
    else done();
  }

  async function onCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    const result = await send('POST', '/api/auth/two-factor/verify-totp', {
      code: String(form.get('code') ?? '').replace(/\s+/g, ''),
    });
    setBusy(false);
    if (!result.ok) {
      setError(
        result.status === 400 || result.status === 401
          ? t('signIn.codeInvalid')
          : describeError(t, result, t('signIn.codeFailed')),
      );
      return;
    }
    done();
  }

  if (step === 'code') {
    return (
      <form method="post" onSubmit={onCode} className="grid gap-4">
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        <Field id="code" label={t('signIn.codeLabel')} hint={t('signIn.codeHint')}>
          <Input
            id="code"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9 ]{6,7}"
            maxLength={7}
            required
            autoFocus
          />
        </Field>
        <Button type="submit" disabled={busy}>
          {busy ? t('signIn.checking') : t('signIn.verifySubmit')}
        </Button>
      </form>
    );
  }

  return (
    <form method="post" onSubmit={onPassword} className="grid gap-4">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Field id="email" label={t('signIn.email')}>
        <Input id="email" name="email" type="email" autoComplete="email" required />
      </Field>
      <Field id="password" label={t('signIn.password')}>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
        />
      </Field>
      <Button type="submit" disabled={busy}>
        {busy ? t('signIn.signingIn') : t('signIn.submit')}
      </Button>
    </form>
  );
}
