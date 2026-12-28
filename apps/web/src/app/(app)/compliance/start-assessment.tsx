'use client';

import { Alert, Button, Select } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';

export function StartAssessmentForm({
  catalogues,
}: {
  catalogues: Array<{ id: string; label: string }>;
}) {
  const t = useT();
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
      setError(describeError(t, result, t('compliance.startFailed')));
      return;
    }
    router.push('/compliance/assessment');
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="grid max-w-2xl gap-4" data-testid="start-assessment-form">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Field id="catalogue" label={t('compliance.catalogueVersion')}>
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
          {busy ? t('compliance.starting') : t('compliance.start')}
        </Button>
      </div>
    </form>
  );
}

export function ArchiveButton({ assessmentId }: { assessmentId: string }) {
  const t = useT();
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
            if (!window.confirm(t('compliance.archiveConfirm'))) return;
            setBusy(true);
            setError(null);
            const result = await send('POST', `/api/v1/assessments/${assessmentId}/archive`);
            setBusy(false);
            if (!result.ok) setError(describeError(t, result, t('compliance.archiveFailed')));
            else router.refresh();
          }}
        >
          {t('compliance.archive')}
        </Button>
      </div>
    </div>
  );
}
