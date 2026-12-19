'use client';

import { Alert, Button, Select, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { send } from '@/lib/client-api';
import { governanceError, newIdempotencyKey } from '@/lib/governance-client';

/** A manual erasure task, or one tied to a retention rule. Privacy-request erasures come from D2's screens. */
export function CreateErasureForm({ rules }: { rules: { id: string; label: string }[] }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [source, setSource] = useState<'MANUAL' | 'RETENTION_REVIEW'>('MANUAL');

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    setBusy(true);
    setError(null);
    const result = await send(
      'POST',
      '/api/v1/erasure',
      {
        source,
        scope_description: String(form.get('scope') ?? '').trim(),
        ...(source === 'RETENTION_REVIEW' ? { retention_rule_id: String(form.get('rule')) } : {}),
      },
      { 'Idempotency-Key': newIdempotencyKey() },
    );
    setBusy(false);
    if (!result.ok) {
      setError(governanceError(result, 'The erasure task was not saved.'));
      return;
    }
    formEl.reset();
    setSource('MANUAL');
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4" aria-label="New erasure task">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="er-source" label="Where it comes from">
          <Select
            id="er-source"
            value={source}
            onChange={(e) => setSource(e.target.value as typeof source)}
          >
            <option value="MANUAL">Manual</option>
            <option value="RETENTION_REVIEW">Retention review</option>
          </Select>
        </Field>
        {source === 'RETENTION_REVIEW' ? (
          <Field id="er-rule" label="Retention rule">
            <Select id="er-rule" name="rule" required defaultValue="">
              <option value="" disabled>
                Choose a rule
              </option>
              {rules.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
      </div>
      <Field
        id="er-scope"
        label="What is deleted, and where"
        hint="Describe the data and the system, without personal data."
      >
        <Textarea id="er-scope" name="scope" required maxLength={1000} />
      </Field>
      <div>
        <Button type="submit" disabled={busy}>
          {busy ? 'Saving…' : 'Add erasure task'}
        </Button>
      </div>
    </form>
  );
}
