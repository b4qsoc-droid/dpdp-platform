'use client';

import { Alert, Button, Select, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { send } from '@/lib/client-api';
import { governanceError, newIdempotencyKey } from '@/lib/governance-client';

/** A manual erasure task, or one tied to a retention rule. Privacy-request erasures come from D2's screens. */
export function CreateErasureForm({ rules }: { rules: { id: string; label: string }[] }) {
  const t = useT();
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
      setError(governanceError(t, result, t('governance.erasure.form.notSaved')));
      return;
    }
    formEl.reset();
    setSource('MANUAL');
    router.refresh();
  }

  return (
    <form
      onSubmit={onSubmit}
      className="grid gap-4"
      aria-label={t('governance.erasure.form.label')}
    >
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="er-source" label={t('governance.erasure.form.source')}>
          <Select
            id="er-source"
            value={source}
            onChange={(e) => setSource(e.target.value as typeof source)}
          >
            <option value="MANUAL">{t('governance.erasure.form.manual')}</option>
            <option value="RETENTION_REVIEW">{t('governance.erasure.form.retentionReview')}</option>
          </Select>
        </Field>
        {source === 'RETENTION_REVIEW' ? (
          <Field id="er-rule" label={t('governance.erasure.form.rule')}>
            <Select id="er-rule" name="rule" required defaultValue="">
              <option value="" disabled>
                {t('governance.erasure.form.chooseRule')}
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
        label={t('governance.erasure.form.scope')}
        hint={t('governance.erasure.form.scopeHint')}
      >
        <Textarea id="er-scope" name="scope" required maxLength={1000} />
      </Field>
      <div>
        <Button type="submit" disabled={busy}>
          {busy ? t('common.saving') : t('governance.erasure.form.submit')}
        </Button>
      </div>
    </form>
  );
}
