'use client';

import { Alert, Button, Input, Select, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { send } from '@/lib/client-api';
import { governanceError, newIdempotencyKey } from '@/lib/governance-client';
import { RETENTION_TRIGGER_LABEL_KEY } from '@/lib/governance-labels';

export function RuleForm() {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [advance, setAdvance] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    const num = (name: string) => {
      const v = String(form.get(name) ?? '').trim();
      return v ? Number(v) : undefined;
    };
    const description = String(form.get('description') ?? '').trim();
    setBusy(true);
    setError(null);
    const result = await send(
      'POST',
      '/api/v1/retention',
      {
        name: String(form.get('name') ?? '').trim(),
        trigger: String(form.get('trigger')),
        legal_basis: String(form.get('legal_basis') ?? '').trim(),
        requires_advance_notice: advance,
        ...(description ? { description } : {}),
        ...(num('period') !== undefined ? { retention_period_days: num('period') } : {}),
        ...(num('review') !== undefined ? { review_interval_days: num('review') } : {}),
        ...(advance && num('notice') !== undefined ? { advance_notice_hours: num('notice') } : {}),
      },
      { 'Idempotency-Key': newIdempotencyKey() },
    );
    setBusy(false);
    if (!result.ok) {
      setError(governanceError(t, result, t('governance.retention.ruleForm.notSaved')));
      return;
    }
    formEl.reset();
    setAdvance(false);
    router.refresh();
  }

  return (
    <form
      onSubmit={onSubmit}
      className="grid gap-4"
      aria-label={t('governance.retention.ruleForm.label')}
    >
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="rule-name" label={t('governance.retention.ruleForm.name')}>
          <Input id="rule-name" name="name" required maxLength={200} />
        </Field>
        <Field id="rule-trigger" label={t('governance.retention.ruleForm.trigger')}>
          <Select id="rule-trigger" name="trigger" defaultValue="FROM_COLLECTION">
            {Object.entries(RETENTION_TRIGGER_LABEL_KEY).map(([v, key]) => (
              <option key={v} value={v}>
                {t(key)}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="rule-period" label={t('governance.retention.ruleForm.period')}>
          <Input id="rule-period" name="period" type="number" min={1} max={36500} />
        </Field>
        <Field id="rule-review" label={t('governance.retention.ruleForm.review')}>
          <Input id="rule-review" name="review" type="number" min={1} max={3650} />
        </Field>
      </div>
      <Field
        id="rule-basis"
        label={t('governance.retention.ruleForm.basis')}
        hint={t('governance.retention.ruleForm.basisHint')}
      >
        <Textarea id="rule-basis" name="legal_basis" required maxLength={1000} />
      </Field>
      <Field id="rule-description" label={t('governance.retention.ruleForm.description')}>
        <Textarea id="rule-description" name="description" maxLength={2000} />
      </Field>
      <div className="grid gap-3">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={advance}
            onChange={(e) => setAdvance(e.target.checked)}
            aria-describedby="rule-advance-hint"
          />
          {t('governance.retention.ruleForm.advance')}
        </label>
        <p id="rule-advance-hint" className="text-xs text-muted-foreground">
          {t('governance.retention.ruleForm.advanceHint')}
        </p>
        {advance ? (
          <Field id="rule-notice" label={t('governance.retention.ruleForm.notice')}>
            <Input id="rule-notice" name="notice" type="number" min={1} max={8760} required />
          </Field>
        ) : null}
      </div>
      <div>
        <Button type="submit" disabled={busy}>
          {busy ? t('common.saving') : t('governance.retention.ruleForm.submit')}
        </Button>
      </div>
    </form>
  );
}
