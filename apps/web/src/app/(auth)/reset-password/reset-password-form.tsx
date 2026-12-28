'use client';

import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@dpdp/auth/password-policy';
import { Alert, Button, Input } from '@dpdp/ui';
import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { describeError, send, type ClientResult } from '@/lib/client-api';

type Outcome = 'done' | 'invalid_link' | 'password_length' | 'error';

/**
 * What Better Auth's answer to POST /api/auth/reset-password means for the page. It answers
 * INVALID_TOKEN for a token that is unknown, already used or past its hour alike, and USER_NOT_FOUND
 * if the account went away: all are "this link no longer works".
 */
export function resetOutcome(result: Pick<ClientResult<unknown>, 'ok' | 'code'>): Outcome {
  if (result.ok) return 'done';
  switch (result.code) {
    case 'INVALID_TOKEN':
    case 'USER_NOT_FOUND':
      return 'invalid_link';
    case 'PASSWORD_TOO_SHORT':
    case 'PASSWORD_TOO_LONG':
      return 'password_length';
    default:
      return 'error';
  }
}

export function InvalidResetLink() {
  const t = useT();
  return (
    <div className="grid gap-4">
      <Alert variant="destructive">{t('resetPassword.invalidLink')}</Alert>
      <Link className="text-sm text-primary underline" href="/forgot-password">
        {t('resetPassword.requestNew')}
      </Link>
    </div>
  );
}

/**
 * The token comes from the emailed link once, as a prop. It is sent only in the POST body, never put
 * into a link, and the address bar drops it at once, so it stays out of the browser history and of any
 * URL a later request carries (the pages also send no Referer: `no-referrer`).
 */
export function ResetPasswordForm({ token }: { token: string | null }) {
  const t = useT();
  // Kept from the first render: the page may render again without the query once the address bar drops it.
  const [linkToken] = useState(token);
  const [state, setState] = useState<'form' | 'invalid_link' | 'done'>(
    token ? 'form' : 'invalid_link',
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lengthRule = { min: PASSWORD_MIN_LENGTH, max: PASSWORD_MAX_LENGTH };

  useEffect(() => {
    if (window.location.search) window.history.replaceState(null, '', window.location.pathname);
  }, []);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const newPassword = String(form.get('newPassword') ?? '');
    if (newPassword !== String(form.get('confirmPassword') ?? '')) {
      setError(t('resetPassword.mismatch'));
      return;
    }
    setBusy(true);
    setError(null);
    const result = await send('POST', '/api/auth/reset-password', {
      token: linkToken,
      newPassword,
    });
    setBusy(false);
    switch (resetOutcome(result)) {
      case 'done':
        formElement.reset();
        setState('done');
        return;
      case 'invalid_link':
        setState('invalid_link');
        return;
      case 'password_length':
        setError(t('resetPassword.passwordLength', lengthRule));
        return;
      default:
        setError(describeError(t, result, t('resetPassword.failed')));
    }
  }

  if (state === 'invalid_link') return <InvalidResetLink />;

  if (state === 'done') {
    return (
      <div className="grid gap-4">
        <Alert variant="success">{t('resetPassword.done')}</Alert>
        <Link className="text-sm text-primary underline" href="/sign-in">
          {t('resetPassword.signIn')}
        </Link>
      </div>
    );
  }

  return (
    <form method="post" onSubmit={onSubmit} className="grid gap-4">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Field
        id="newPassword"
        label={t('resetPassword.newPassword')}
        hint={t('resetPassword.passwordHint', lengthRule)}
      >
        <Input
          id="newPassword"
          name="newPassword"
          type="password"
          autoComplete="new-password"
          minLength={PASSWORD_MIN_LENGTH}
          maxLength={PASSWORD_MAX_LENGTH}
          required
          aria-describedby="newPassword-hint"
        />
      </Field>
      <Field id="confirmPassword" label={t('resetPassword.confirmPassword')}>
        <Input
          id="confirmPassword"
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          minLength={PASSWORD_MIN_LENGTH}
          maxLength={PASSWORD_MAX_LENGTH}
          required
        />
      </Field>
      <Button type="submit" disabled={busy}>
        {busy ? t('resetPassword.saving') : t('resetPassword.submit')}
      </Button>
    </form>
  );
}
