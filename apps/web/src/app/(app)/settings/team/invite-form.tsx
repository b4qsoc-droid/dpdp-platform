'use client';

import { Alert, Button, Input, Select } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';
import { ROLE_LABEL_KEY } from '@/lib/format';

export function InviteForm() {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const email = String(form.get('email') ?? '').trim();
    setBusy(true);
    setError(null);
    setSent(null);
    const result = await send('POST', '/api/v1/users/invite', {
      email,
      role: String(form.get('role')),
    });
    setBusy(false);
    if (!result.ok) {
      setError(
        result.status === 409
          ? t('team.inviteConflict')
          : describeError(t, result, t('team.inviteFailed')),
      );
      return;
    }
    formElement.reset();
    setSent(t('team.inviteSent', { email }));
    router.refresh();
  }

  return (
    <form
      onSubmit={onSubmit}
      className="grid gap-4 sm:grid-cols-[1fr_14rem_auto] sm:items-end"
      data-testid="invite-form"
    >
      <div className="sm:col-span-3 grid gap-2">
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        {sent ? <Alert variant="success">{sent}</Alert> : null}
      </div>
      <Field id="invite-email" label={t('team.emailAddress')}>
        <Input id="invite-email" name="email" type="email" required autoComplete="off" />
      </Field>
      <Field id="invite-role" label={t('team.col.role')}>
        <Select id="invite-role" name="role" defaultValue="DEPARTMENT_OWNER">
          {Object.entries(ROLE_LABEL_KEY).map(([value, key]) => (
            <option key={value} value={value}>
              {t(key)}
            </option>
          ))}
        </Select>
      </Field>
      <Button type="submit" disabled={busy}>
        {busy ? t('verifyEmail.sending') : t('team.sendInvitation')}
      </Button>
    </form>
  );
}
