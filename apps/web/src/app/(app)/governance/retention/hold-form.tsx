'use client';

import { Alert, Button, Input, Select, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { send } from '@/lib/client-api';
import { governanceError, newIdempotencyKey } from '@/lib/governance-client';

export function HoldForm({ assets }: { assets: { id: string; label: string }[] }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    const asset = String(form.get('asset') ?? '');
    const scope = String(form.get('scope') ?? '').trim();
    setBusy(true);
    setError(null);
    const result = await send(
      'POST',
      '/api/v1/legal-holds',
      {
        name: String(form.get('name') ?? '').trim(),
        reason: String(form.get('reason') ?? '').trim(),
        ...(asset ? { data_asset_id: asset } : {}),
        ...(scope ? { scope_description: scope } : {}),
      },
      { 'Idempotency-Key': newIdempotencyKey() },
    );
    setBusy(false);
    if (!result.ok) {
      setError(governanceError(result, 'The hold was not saved.'));
      return;
    }
    formEl.reset();
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4" aria-label="New legal hold">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="hold-name" label="Name">
          <Input id="hold-name" name="name" required maxLength={200} />
        </Field>
        <Field id="hold-asset" label="System held (optional)">
          <Select id="hold-asset" name="asset" defaultValue="">
            <option value="">None</option>
            {assets.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field id="hold-reason" label="Reason">
        <Textarea id="hold-reason" name="reason" required maxLength={1000} />
      </Field>
      <Field
        id="hold-scope"
        label="Scope description"
        hint="Needed when no system is chosen. Describe what is held, without personal data."
      >
        <Textarea id="hold-scope" name="scope" maxLength={1000} />
      </Field>
      <div>
        <Button type="submit" disabled={busy}>
          {busy ? 'Saving…' : 'Add legal hold'}
        </Button>
      </div>
    </form>
  );
}
