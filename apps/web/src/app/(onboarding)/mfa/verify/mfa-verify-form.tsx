'use client';

import { Alert, Button, Input } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';

export function MfaVerifyForm() {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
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
          ? t('mfa.codeInvalid')
          : describeError(t, result, t('mfa.codeFailed')),
      );
      return;
    }
    router.push('/');
    router.refresh();
  }

  return (
    <form method="post" onSubmit={onSubmit} className="grid gap-4">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Field id="code" label={t('mfa.authenticatorCode')}>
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
        {busy ? t('mfa.checking') : t('mfa.verify')}
      </Button>
    </form>
  );
}
