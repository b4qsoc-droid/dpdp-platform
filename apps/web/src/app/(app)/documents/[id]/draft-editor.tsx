'use client';

import type { Schemas } from '@dpdp/shared-types';
import { Alert, Button, Input, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';
import { dayToIso, isoToDay } from '@/lib/document-labels';

/** The editable Markdown of the open draft, its change note and effective date. */
export function DraftEditor({
  documentId,
  draft,
  changeNote,
  effectiveAt,
}: {
  documentId: string;
  draft: Schemas['DocumentDraft'];
  changeNote: string | null;
  effectiveAt: string | null;
}) {
  const t = useT();
  const router = useRouter();
  const [body, setBody] = useState(draft.body);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    setNotice(null);
    const note = String(form.get('change_note') ?? '').trim();
    const result = await send('PUT', `/api/v1/documents/${documentId}/draft`, {
      body,
      change_note: note || null,
      effective_at: dayToIso(String(form.get('effective') ?? '')),
    });
    setBusy(false);
    if (!result.ok) {
      setError(
        result.code === 'not_draft'
          ? t('documents.notDraft')
          : describeError(t, result, t('documents.saveFailed')),
      );
      return;
    }
    setNotice(t('documents.draftSaved'));
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4" data-testid="draft-editor">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {notice ? <Alert data-testid="draft-saved">{notice}</Alert> : null}
      {draft.unfilled_placeholders.length > 0 ? (
        <Alert variant="warning" data-testid="unfilled-placeholders">
          {t('documents.unfilled', {
            names: draft.unfilled_placeholders.map((n) => `{{${n}}}`).join(', '),
          })}
        </Alert>
      ) : null}
      {draft.record_placeholders.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          {t('documents.recordPlaceholders', {
            names: draft.record_placeholders.map((n) => `{{${n}}}`).join(', '),
          })}
        </p>
      ) : null}
      <Field id="draft-body" label={t('documents.field.body')} hint={t('documents.field.bodyHint')}>
        <Textarea
          id="draft-body"
          name="body"
          rows={18}
          className="font-mono text-xs"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          maxLength={200000}
          required
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="draft-note" label={t('documents.field.changeNote')}>
          <Input
            id="draft-note"
            name="change_note"
            defaultValue={changeNote ?? ''}
            maxLength={1000}
          />
        </Field>
        <Field id="draft-effective" label={t('documents.field.effective')}>
          <Input
            id="draft-effective"
            name="effective"
            type="date"
            defaultValue={isoToDay(effectiveAt)}
          />
        </Field>
      </div>
      <div>
        <Button type="submit" variant="outline" disabled={busy} data-testid="save-draft">
          {busy ? t('common.saving') : t('documents.saveDraft')}
        </Button>
      </div>
    </form>
  );
}
