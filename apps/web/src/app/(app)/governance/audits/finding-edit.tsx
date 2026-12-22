'use client';

import type { Schemas } from '@dpdp/shared-types';
import { Alert, Button, Input, Select, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { send } from '@/lib/client-api';
import { dateToIso, governanceError } from '@/lib/governance-client';
import { SEVERITY_LABEL_KEY } from '@/lib/governance-labels';

/**
 * Edits an open finding. Only the fields the person changed are sent. A closed or risk-accepted finding is
 * final: the screen does not offer this form for it, and the API refuses it too.
 */
export function FindingEdit({
  finding,
  owners,
}: {
  finding: Schemas['Finding'];
  owners: { id: string; label: string }[];
}) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const f = finding;
  const id = (name: string) => `fe-${f.id}-${name}`;
  const ownerKnown = f.owner_user_id === null || owners.some((o) => o.id === f.owner_user_id);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (key: string) => String(form.get(key) ?? '').trim();
    const patch: Record<string, unknown> = {};
    if (text('title') !== f.title) patch.title = text('title');
    if (text('description') !== f.description) patch.description = text('description');
    if (text('severity') !== f.severity) patch.severity = text('severity');
    if (text('plan') !== (f.remediation_plan ?? '')) patch.remediation_plan = text('plan') || null;
    if (text('owner') !== (f.owner_user_id ?? '')) patch.owner_user_id = text('owner') || null;
    if (text('due') !== (f.due_at ?? '').slice(0, 10)) {
      patch.due_at = text('due') ? dateToIso(text('due')) : null;
    }
    setError(null);
    setNotice(null);
    if (Object.keys(patch).length === 0) {
      setNotice(t('governance.audits.edit.nothing'));
      return;
    }
    setBusy(true);
    const result = await send('PATCH', `/api/v1/findings/${f.id}`, patch);
    setBusy(false);
    if (!result.ok) {
      setError(governanceError(t, result, t('governance.audits.findingForm.notSaved')));
      router.refresh();
      return;
    }
    setNotice(t('governance.audits.edit.saved'));
    router.refresh();
  }

  return (
    <details className="mt-2" data-testid={`finding-edit-${f.id}`}>
      <summary className="cursor-pointer text-sm underline">
        {t('governance.audits.edit.open')}
      </summary>
      <form
        onSubmit={onSubmit}
        className="mt-2 grid gap-3"
        aria-label={t('governance.audits.edit.label')}
      >
        {error ? (
          <Alert variant="destructive" data-testid="edit-error">
            {error}
          </Alert>
        ) : null}
        {notice ? <Alert variant="success">{notice}</Alert> : null}
        <Field id={id('title')} label={t('governance.audits.findingForm.title')}>
          <Input id={id('title')} name="title" required maxLength={200} defaultValue={f.title} />
        </Field>
        <Field id={id('severity')} label={t('governance.audits.findingForm.severity')}>
          <Select id={id('severity')} name="severity" defaultValue={f.severity}>
            {Object.entries(SEVERITY_LABEL_KEY).map(([v, key]) => (
              <option key={v} value={v}>
                {t(key)}
              </option>
            ))}
          </Select>
        </Field>
        <Field id={id('owner')} label={t('governance.audits.findingForm.owner')}>
          <Select id={id('owner')} name="owner" defaultValue={f.owner_user_id ?? ''}>
            <option value="">{t('governance.audits.edit.noOwner')}</option>
            {ownerKnown ? null : (
              <option value={f.owner_user_id ?? ''}>
                {t('governance.audits.edit.teamMember')}
              </option>
            )}
            {owners.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field id={id('due')} label={t('governance.audits.findingForm.due')}>
          <Input
            id={id('due')}
            name="due"
            type="date"
            defaultValue={(f.due_at ?? '').slice(0, 10)}
          />
        </Field>
        <Field id={id('description')} label={t('governance.audits.findingForm.description')}>
          <Textarea
            id={id('description')}
            name="description"
            required
            maxLength={2000}
            defaultValue={f.description}
          />
        </Field>
        <Field id={id('plan')} label={t('governance.audits.findingForm.plan')}>
          <Textarea
            id={id('plan')}
            name="plan"
            maxLength={2000}
            defaultValue={f.remediation_plan ?? ''}
          />
        </Field>
        <div>
          <Button type="submit" variant="outline" disabled={busy}>
            {busy ? t('common.saving') : t('governance.audits.edit.save')}
          </Button>
        </div>
      </form>
    </details>
  );
}
