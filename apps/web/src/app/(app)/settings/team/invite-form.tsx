'use client';

import { Alert, Button, Input, Select } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { describeError, send } from '@/lib/client-api';
import { ROLE_LABELS } from '@/lib/format';

export function InviteForm() {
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
          ? 'That person is already a member, or the plan’s user limit is reached.'
          : describeError(result, 'We could not send the invitation.'),
      );
      return;
    }
    formElement.reset();
    setSent(`Invitation sent to ${email}.`);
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
      <Field id="invite-email" label="Email address">
        <Input id="invite-email" name="email" type="email" required autoComplete="off" />
      </Field>
      <Field id="invite-role" label="Role">
        <Select id="invite-role" name="role" defaultValue="DEPARTMENT_OWNER">
          {Object.entries(ROLE_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
      </Field>
      <Button type="submit" disabled={busy}>
        {busy ? 'Sending…' : 'Send invitation'}
      </Button>
    </form>
  );
}
