'use client';

import { Alert, Button, Input, Select, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { send } from '@/lib/client-api';
import { governanceError, newIdempotencyKey, utcDateTimeToIso } from '@/lib/governance-client';
import { SEVERITY_LABEL } from '@/lib/governance-labels';

/** Report an incident. `aware_at` starts the 72-hour clock and cannot be edited afterwards. */
export function ReportForm() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    const estimate = String(form.get('estimate') ?? '').trim();
    const description = String(form.get('description') ?? '').trim();
    setBusy(true);
    setError(null);
    const result = await send<{ id: string }>(
      'POST',
      '/api/v1/incidents',
      {
        title: String(form.get('title') ?? '').trim(),
        severity: String(form.get('severity')),
        detected_at: utcDateTimeToIso(String(form.get('detected_at'))),
        aware_at: utcDateTimeToIso(String(form.get('aware_at'))),
        ...(description ? { description } : {}),
        ...(estimate ? { affected_principals_estimate: Number(estimate) } : {}),
      },
      { 'Idempotency-Key': newIdempotencyKey() },
    );
    setBusy(false);
    if (!result.ok || !result.data) {
      setError(governanceError(result, 'The incident was not saved.'));
      return;
    }
    router.push(`/governance/breach/${result.data.id}`);
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4" aria-label="Report an incident">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="inc-title" label="Title">
          <Input id="inc-title" name="title" required maxLength={200} />
        </Field>
        <Field id="inc-severity" label="Severity">
          <Select id="inc-severity" name="severity" defaultValue="MEDIUM">
            {Object.entries(SEVERITY_LABEL).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="inc-detected" label="Detected at (UTC)">
          <Input id="inc-detected" name="detected_at" type="datetime-local" required />
        </Field>
        <Field
          id="inc-aware"
          label="Aware at (UTC)"
          hint="When the organisation became aware of the breach. This starts the 72-hour clock and cannot be changed later."
        >
          <Input id="inc-aware" name="aware_at" type="datetime-local" required />
        </Field>
        <Field id="inc-estimate" label="Estimated people affected (optional)">
          <Input id="inc-estimate" name="estimate" type="number" min={0} step={1} />
        </Field>
      </div>
      <Field id="inc-description" label="What happened (optional, no personal data)">
        <Textarea id="inc-description" name="description" maxLength={2000} />
      </Field>
      <div>
        <Button type="submit" disabled={busy}>
          {busy ? 'Saving…' : 'Report incident'}
        </Button>
      </div>
    </form>
  );
}
