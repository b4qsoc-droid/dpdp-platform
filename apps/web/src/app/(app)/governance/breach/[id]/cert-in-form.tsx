'use client';

import { Alert, Button, Select, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { send } from '@/lib/client-api';
import { governanceError } from '@/lib/governance-client';

/** Records the person's CERT-In assessment. The platform stores the answer; it does not decide it. */
export function CertInForm({
  incidentId,
  current,
  notes,
}: {
  incidentId: string;
  current: boolean | null;
  notes: string | null;
}) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const note = String(form.get('notes') ?? '').trim();
    setBusy(true);
    setError(null);
    const result = await send('PATCH', `/api/v1/incidents/${incidentId}`, {
      cert_in_applicable: String(form.get('applicable')) === 'yes',
      ...(note ? { cert_in_assessment_notes: note } : {}),
    });
    setBusy(false);
    if (!result.ok) {
      setError(governanceError(t, result, t('governance.breach.certin.notSaved')));
      return;
    }
    router.refresh();
  }

  return (
    <form
      onSubmit={onSubmit}
      className="grid gap-3"
      aria-label={t('governance.breach.certin.title')}
    >
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <div className="grid gap-3 sm:grid-cols-[16rem_1fr]">
        <Field id="certin-applicable" label={t('governance.breach.certin.question')}>
          <Select
            id="certin-applicable"
            name="applicable"
            defaultValue={current === null ? '' : current ? 'yes' : 'no'}
            required
          >
            <option value="" disabled>
              {t('governance.breach.certin.optNone')}
            </option>
            <option value="yes">{t('governance.breach.certin.optYes')}</option>
            <option value="no">{t('governance.breach.certin.optNo')}</option>
          </Select>
        </Field>
        <Field id="certin-notes" label={t('governance.breach.certin.notes')}>
          <Textarea id="certin-notes" name="notes" defaultValue={notes ?? ''} maxLength={2000} />
        </Field>
      </div>
      <div>
        <Button type="submit" variant="outline" disabled={busy}>
          {busy ? t('common.saving') : t('governance.breach.certin.save')}
        </Button>
      </div>
    </form>
  );
}
