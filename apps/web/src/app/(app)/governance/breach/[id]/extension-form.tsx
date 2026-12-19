'use client';

import { Alert, Button, Input, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { send } from '@/lib/client-api';
import { governanceError, utcDateTimeToIso } from '@/lib/governance-client';

/** Records a deadline extension granted by the Board. The reference and a reason are required. */
export function ExtensionForm({ incidentId }: { incidentId: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    const result = await send('POST', `/api/v1/incidents/${incidentId}/extension`, {
      board_extension_until: utcDateTimeToIso(String(form.get('until'))),
      board_extension_reference: String(form.get('reference') ?? '').trim(),
      reason: String(form.get('reason') ?? '').trim(),
    });
    setBusy(false);
    if (!result.ok) {
      setError(governanceError(result, 'The extension was not saved.'));
      return;
    }
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-3" aria-label="Record a Board extension">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="ext-until" label="New deadline (UTC)">
          <Input id="ext-until" name="until" type="datetime-local" required />
        </Field>
        <Field id="ext-ref" label="The Board's reference">
          <Input id="ext-ref" name="reference" required maxLength={200} />
        </Field>
      </div>
      <Field id="ext-reason" label="Reason">
        <Textarea id="ext-reason" name="reason" required maxLength={1000} />
      </Field>
      <div>
        <Button type="submit" disabled={busy}>
          {busy ? 'Saving…' : 'Record extension'}
        </Button>
      </div>
    </form>
  );
}
