'use client';

import { Alert, Button, Select } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { describeError, send } from '@/lib/client-api';

export function StartAssessmentForm({
  catalogues,
}: {
  catalogues: Array<{ id: string; label: string }>;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    const result = await send('POST', '/api/v1/assessments', {
      catalogue_version_id: String(form.get('catalogue')),
    });
    setBusy(false);
    if (!result.ok) {
      setError(describeError(result, 'We could not start the assessment.'));
      return;
    }
    router.push('/compliance/assessment');
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="grid max-w-md gap-4" data-testid="start-assessment-form">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Field id="catalogue" label="Catalogue version">
        <Select id="catalogue" name="catalogue" defaultValue={catalogues[0]?.id}>
          {catalogues.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </Select>
      </Field>
      <div>
        <Button type="submit" disabled={busy}>
          {busy ? 'Starting…' : 'Start assessment'}
        </Button>
      </div>
    </form>
  );
}

export function ArchiveButton({ assessmentId }: { assessmentId: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="grid gap-2">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <div>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={async () => {
            if (
              !window.confirm(
                'Archive this assessment? It becomes read-only and a new version can be started.',
              )
            )
              return;
            setBusy(true);
            setError(null);
            const result = await send('POST', `/api/v1/assessments/${assessmentId}/archive`);
            setBusy(false);
            if (!result.ok) setError(describeError(result, 'We could not archive it.'));
            else router.refresh();
          }}
        >
          Archive assessment
        </Button>
      </div>
    </div>
  );
}
