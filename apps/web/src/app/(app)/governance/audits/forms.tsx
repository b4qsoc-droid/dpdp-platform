'use client';

import { Alert, Button, Input, Select, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { send } from '@/lib/client-api';
import { dateToIso, governanceError, newIdempotencyKey } from '@/lib/governance-client';
import { SEVERITY_LABEL_KEY } from '@/lib/governance-labels';

export function AuditForm() {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    const scope = String(form.get('scope') ?? '').trim();
    setBusy(true);
    setError(null);
    const result = await send(
      'POST',
      '/api/v1/audits',
      {
        title: String(form.get('title') ?? '').trim(),
        audit_type: String(form.get('type')),
        ...(scope ? { scope_description: scope } : {}),
      },
      { 'Idempotency-Key': newIdempotencyKey() },
    );
    setBusy(false);
    if (!result.ok) {
      setError(governanceError(t, result, t('governance.audits.auditForm.notSaved')));
      return;
    }
    formEl.reset();
    router.refresh();
  }

  return (
    <form
      onSubmit={onSubmit}
      className="grid gap-4"
      aria-label={t('governance.audits.auditForm.label')}
    >
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="au-title" label={t('governance.audits.auditForm.title')}>
          <Input id="au-title" name="title" required maxLength={200} />
        </Field>
        <Field id="au-type" label={t('governance.audits.auditForm.type')}>
          <Select id="au-type" name="type" defaultValue="INTERNAL">
            <option value="INTERNAL">{t('governance.audits.type.INTERNAL')}</option>
            <option value="EXTERNAL">{t('governance.audits.type.EXTERNAL')}</option>
          </Select>
        </Field>
      </div>
      <Field id="au-scope" label={t('governance.audits.auditForm.scope')}>
        <Textarea id="au-scope" name="scope" maxLength={2000} />
      </Field>
      <div>
        <Button type="submit" disabled={busy}>
          {busy ? t('common.saving') : t('governance.audits.auditForm.submit')}
        </Button>
      </div>
    </form>
  );
}

export function FindingForm({
  audits,
  owners,
}: {
  audits: { id: string; label: string }[];
  owners: { id: string; label: string }[];
}) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    const owner = String(form.get('owner') ?? '');
    const due = String(form.get('due') ?? '');
    const plan = String(form.get('plan') ?? '').trim();
    setBusy(true);
    setError(null);
    const result = await send(
      'POST',
      '/api/v1/findings',
      {
        audit_id: String(form.get('audit')),
        title: String(form.get('title') ?? '').trim(),
        description: String(form.get('description') ?? '').trim(),
        severity: String(form.get('severity')),
        ...(owner ? { owner_user_id: owner } : {}),
        ...(due ? { due_at: dateToIso(due) } : {}),
        ...(plan ? { remediation_plan: plan } : {}),
      },
      { 'Idempotency-Key': newIdempotencyKey() },
    );
    setBusy(false);
    if (!result.ok) {
      setError(governanceError(t, result, t('governance.audits.findingForm.notSaved')));
      return;
    }
    formEl.reset();
    router.refresh();
  }

  return (
    <form
      onSubmit={onSubmit}
      className="grid gap-4"
      aria-label={t('governance.audits.findingForm.label')}
    >
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="fi-audit" label={t('governance.audits.findingForm.audit')}>
          <Select id="fi-audit" name="audit" required defaultValue="">
            <option value="" disabled>
              {t('governance.audits.findingForm.chooseAudit')}
            </option>
            {audits.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="fi-title" label={t('governance.audits.findingForm.title')}>
          <Input id="fi-title" name="title" required maxLength={200} />
        </Field>
        <Field id="fi-severity" label={t('governance.audits.findingForm.severity')}>
          <Select id="fi-severity" name="severity" defaultValue="MEDIUM">
            {Object.entries(SEVERITY_LABEL_KEY).map(([v, key]) => (
              <option key={v} value={v}>
                {t(key)}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="fi-owner" label={t('governance.audits.findingForm.owner')}>
          <Select id="fi-owner" name="owner" defaultValue="">
            <option value="">{t('governance.audits.findingForm.noOwner')}</option>
            {owners.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="fi-due" label={t('governance.audits.findingForm.due')}>
          <Input id="fi-due" name="due" type="date" />
        </Field>
      </div>
      <Field id="fi-description" label={t('governance.audits.findingForm.description')}>
        <Textarea id="fi-description" name="description" required maxLength={2000} />
      </Field>
      <Field id="fi-plan" label={t('governance.audits.findingForm.plan')}>
        <Textarea id="fi-plan" name="plan" maxLength={2000} />
      </Field>
      <div>
        <Button type="submit" disabled={busy}>
          {busy ? t('common.saving') : t('governance.audits.findingForm.submit')}
        </Button>
      </div>
    </form>
  );
}
