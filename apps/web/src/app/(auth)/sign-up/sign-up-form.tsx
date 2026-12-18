'use client';

import { Alert, Button, Input } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { describeError, send } from '@/lib/client-api';

export function SignUpForm({ next }: { next: string | null }) {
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
      setError(
        describeError(result, 'We could not create the account. Check the details and try again.'),
      );
      return;
    }
    const query = new URLSearchParams({ email });
    if (next) query.set('next', next);
    router.push(`/verify-email?${query.toString()}`);
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4" noValidate={false}>
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Field id="name" label="Your name">
        <Input id="name" name="name" autoComplete="name" required maxLength={120} />
      </Field>
      <Field id="email" label="Work email">
        <Input id="email" name="email" type="email" autoComplete="email" required />
      </Field>
      <Field id="password" label="Password" hint="At least 12 characters.">
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={12}
          maxLength={128}
          required
          aria-describedby="password-hint"
        />
      </Field>
      <Button type="submit" disabled={busy}>
        {busy ? 'Creating…' : 'Create account'}
      </Button>
    </form>
  );
}
