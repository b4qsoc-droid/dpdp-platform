'use client';

import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@dpdp/auth/password-policy';
import { Alert, Button, Input } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';

export function SignUpForm({ next }: { next: string | null }) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get('email') ?? '').trim();
    setBusy(true);
    setError(null);
    const callbackURL = next
      ? `/sign-in?verified=1&next=${encodeURIComponent(next)}`
      : '/sign-in?verified=1';
    const result = await send('POST', '/api/auth/sign-up/email', {
      name: String(form.get('name') ?? '').trim(),
      email,
      password: String(form.get('password') ?? ''),
      callbackURL,
    });
    setBusy(false);
    if (!result.ok) {
      setError(describeError(t, result, t('signUp.failed')));
      return;
    }
    const query = new URLSearchParams({ email });
    if (next) query.set('next', next);
    router.push(`/verify-email?${query.toString()}`);
  }

  return (
    <form method="post" onSubmit={onSubmit} className="grid gap-4" noValidate={false}>
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Field id="name" label={t('signUp.name')}>
        <Input id="name" name="name" autoComplete="name" required maxLength={120} />
      </Field>
      <Field id="email" label={t('signUp.email')}>
        <Input id="email" name="email" type="email" autoComplete="email" required />
      </Field>
      <Field id="password" label={t('signUp.password')} hint={t('signUp.passwordHint')}>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={PASSWORD_MIN_LENGTH}
          maxLength={PASSWORD_MAX_LENGTH}
          required
          aria-describedby="password-hint"
        />
      </Field>
      <Button type="submit" disabled={busy}>
        {busy ? t('signUp.creating') : t('signUp.submit')}
      </Button>
    </form>
  );
}
