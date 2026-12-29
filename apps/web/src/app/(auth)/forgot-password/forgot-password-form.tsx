'use client';

import { Alert, Button, Input } from '@dpdp/ui';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { describeError, send, type ClientResult } from '@/lib/client-api';

/**
 * What the page shows after the request. Every accepted request ends the same way, whatever Better Auth
 * found: it answers 200 with the same body for an unknown address as for a real account, and nothing in
 * that body is read here. Only failures that have nothing to do with the account (a malformed address, a
 * rate limit counted per address whether or not it exists, no network) are shown as errors.
 */
export function requestOutcome(result: Pick<ClientResult<unknown>, 'ok'>): 'sent' | 'error' {
  return result.ok ? 'sent' : 'error';
}

/** The one message shown after any accepted request (the page carries the link back to sign-in). */
export function ForgotPasswordSent() {
  const t = useT();
  return <Alert variant="success">{t('forgotPassword.sent')}</Alert>;
}

export function ForgotPasswordForm() {
  const t = useT();
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    const result = await send('POST', '/api/auth/request-password-reset', {
      email: String(form.get('email') ?? '').trim(),
    });
    setBusy(false);
    if (requestOutcome(result) === 'sent') setSent(true);
    else setError(describeError(t, result, t('forgotPassword.failed')));
  }

  if (sent) return <ForgotPasswordSent />;

  return (
    <form method="post" onSubmit={onSubmit} className="grid gap-4">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Field id="email" label={t('forgotPassword.email')}>
        <Input id="email" name="email" type="email" autoComplete="email" required />
      </Field>
      <Button type="submit" disabled={busy}>
        {busy ? t('forgotPassword.sending') : t('forgotPassword.submit')}
      </Button>
    </form>
  );
}
