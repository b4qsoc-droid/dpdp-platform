'use client';

import { Alert, Button, Input, Select } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';
import { dayToIso, isoToDay } from '@/lib/document-labels';

/** Title, owner and review date: record fields that are not part of any version's text. */
export function DetailsForm({
  documentId,
  title,
  ownerUserId,
  reviewDueAt,
  members,
}: {
  documentId: string;
  title: string;
  ownerUserId: string | null;
  reviewDueAt: string | null;
  members: Array<{ id: string; name: string }>;
}) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await send('PATCH', `/api/v1/documents/${documentId}`, {
      title: String(form.get('title') ?? '').trim(),
      owner_user_id: String(form.get('owner') ?? '') || null,
      review_due_at: dayToIso(String(form.get('review') ?? '')),
    });
    setBusy(false);
    if (!result.ok) {
      setError(
        result.code === 'invalid_owner'
          ? t('documents.invalidOwner')
          : describeError(t, result, t('documents.saveFailed')),
      );
      return;
    }
    setNotice(t('documents.detailsSaved'));
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4" data-testid="details-form">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {notice ? <Alert>{notice}</Alert> : null}
      <div className="grid gap-4 sm:grid-cols-3">
        <Field id="details-title" label={t('documents.field.title')}>
          <Input id="details-title" name="title" defaultValue={title} required maxLength={200} />
        </Field>
        <Field id="details-owner" label={t('documents.field.owner')}>
          <Select id="details-owner" name="owner" defaultValue={ownerUserId ?? ''}>
            <option value="">{t('common.unassigned')}</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          id="details-review"
          label={t('documents.field.review')}
          hint={t('documents.field.reviewHint')}
        >
          <Input
            id="details-review"
            name="review"
            type="date"
            defaultValue={isoToDay(reviewDueAt)}
          />
        </Field>
      </div>
      <div>
        <Button type="submit" variant="outline" disabled={busy}>
          {busy ? t('common.saving') : t('documents.saveDetails')}
        </Button>
      </div>
    </form>
  );
}
