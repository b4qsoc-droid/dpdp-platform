'use client';

import type { Schemas } from '@dpdp/shared-types';
import { Alert, Button, Input, Select } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { describeError, send } from '@/lib/client-api';

/** A date picked in the form becomes the end of that day, UTC. */
const endOfDay = (date: string) => new Date(`${date}T23:59:59Z`).toISOString();

export function SubscriptionForm({
  tenantId,
  isTrial,
  plans,
}: {
  tenantId: string;
  isTrial: boolean;
  plans: Schemas['PlatformPlan'][];
}) {
  const router = useRouter();
  const [mode, setMode] = useState<'extend_trial' | 'activate'>(
    isTrial ? 'extend_trial' : 'activate',
  );
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const note = String(form.get('note') ?? '').trim();
    const body =
      mode === 'extend_trial'
        ? { mode, trial_ends_at: endOfDay(String(form.get('date'))), ...(note ? { note } : {}) }
        : {
            mode,
            plan_code: String(form.get('plan_code')),
            current_period_end: endOfDay(String(form.get('date'))),
            ...(note ? { note } : {}),
          };
    setBusy(true);
    setError(null);
    setDone(null);
    const result = await send('PUT', `/api/v1/admin/tenants/${tenantId}/subscription`, body);
    setBusy(false);
    if (!result.ok) {
      setError(describeError(result, 'We could not change the subscription.'));
      return;
    }
    setDone(mode === 'extend_trial' ? 'The trial was extended.' : 'The plan was activated.');
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-3 border-t pt-3" data-testid="subscription-form">
      <p className="text-sm font-medium">Change plan or trial</p>
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {done ? <Alert variant="success">{done}</Alert> : null}
      <Field id="sub-mode" label="Action">
        <Select id="sub-mode" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
          <option value="extend_trial">Extend the trial</option>
          <option value="activate">Activate a plan</option>
        </Select>
      </Field>
      {mode === 'activate' ? (
        <Field id="sub-plan" label="Plan">
          <Select id="sub-plan" name="plan_code" required>
            {plans.map((p) => (
              <option key={p.code} value={p.code}>
                {p.name} ({p.code})
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      <Field
        id="sub-date"
        label={mode === 'extend_trial' ? 'New trial end date (UTC)' : 'Paid until (UTC)'}
        hint={
          mode === 'extend_trial'
            ? 'Later than the current end, at most 90 days from today.'
            : 'In the future, at most 5 years ahead.'
        }
      >
        <Input id="sub-date" name="date" type="date" required aria-describedby="sub-date-hint" />
      </Field>
      <Field id="sub-note" label="Note (optional, staff only)">
        <Input id="sub-note" name="note" maxLength={500} />
      </Field>
      <Button type="submit" disabled={busy || (mode === 'activate' && plans.length === 0)}>
        {mode === 'extend_trial' ? 'Extend trial' : 'Activate plan'}
      </Button>
      {mode === 'activate' && plans.length === 0 ? (
        <p className="text-xs text-muted-foreground">No paid plan is available to activate.</p>
      ) : null}
    </form>
  );
}
