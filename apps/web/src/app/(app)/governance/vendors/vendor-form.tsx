'use client';

import { Alert, Button, Input, Select, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { send } from '@/lib/client-api';
import { dateToIso, governanceError, newIdempotencyKey } from '@/lib/governance-client';
import { VENDOR_ROLE_LABEL_KEY } from '@/lib/governance-labels';

export function VendorForm() {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    const services = String(form.get('services') ?? '').trim();
    const country = String(form.get('country') ?? '')
      .trim()
      .toUpperCase();
    const review = String(form.get('review') ?? '');
    setBusy(true);
    setError(null);
    const result = await send(
      'POST',
      '/api/v1/vendors',
      {
        name: String(form.get('name') ?? '').trim(),
        role: String(form.get('role')),
        ...(services ? { services } : {}),
        ...(country ? { country_code: country } : {}),
        ...(review ? { next_review_at: dateToIso(review) } : {}),
      },
      { 'Idempotency-Key': newIdempotencyKey() },
    );
    setBusy(false);
    if (!result.ok) {
      setError(governanceError(t, result, t('governance.vendors.form.notSaved')));
      return;
    }
    formEl.reset();
    router.refresh();
  }

  return (
    <form
      onSubmit={onSubmit}
      className="grid gap-4"
      aria-label={t('governance.vendors.form.label')}
    >
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="v-name" label={t('governance.vendors.form.name')}>
          <Input id="v-name" name="name" required maxLength={200} />
        </Field>
        <Field id="v-role" label={t('governance.vendors.form.role')}>
          <Select id="v-role" name="role" defaultValue="DATA_PROCESSOR">
            {Object.entries(VENDOR_ROLE_LABEL_KEY).map(([v, key]) => (
              <option key={v} value={v}>
                {t(key)}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          id="v-country"
          label={t('governance.vendors.form.country')}
          hint={t('governance.vendors.form.countryHint')}
        >
          <Input id="v-country" name="country" maxLength={2} pattern="[A-Za-z]{2}" />
        </Field>
        <Field id="v-review" label={t('governance.vendors.form.review')}>
          <Input id="v-review" name="review" type="date" />
        </Field>
      </div>
      <Field id="v-services" label={t('governance.vendors.form.services')}>
        <Textarea id="v-services" name="services" maxLength={1000} />
      </Field>
      <div>
        <Button type="submit" disabled={busy}>
          {busy ? t('common.saving') : t('governance.vendors.form.submit')}
        </Button>
      </div>
    </form>
  );
}
