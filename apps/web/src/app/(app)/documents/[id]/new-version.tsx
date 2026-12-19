'use client';

import type { Schemas } from '@dpdp/shared-types';
import { Alert, Button, Input } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { putAndComplete, uploadSpec } from '@/components/documents/upload';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';
import { UPLOAD_ACCEPT } from '@/lib/document-labels';

/**
 * Starts the next version. A text document copies the newest version's text into a new draft; an
 * uploaded document takes a new file. Approved versions are never changed: they stay in the history.
 */
export function NewVersion({
  documentId,
  kind,
}: {
  documentId: string;
  kind: Schemas['DocumentVersion']['kind'];
}) {
  const t = useT();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const note = String(form.get('change_note') ?? '').trim();
    setError(null);
    let file: File | null = null;
    let spec: Schemas['UploadSpec'] | undefined;
    if (kind === 'FILE') {
      const chosen = form.get('file');
      if (!(chosen instanceof File) || chosen.size === 0) {
        setError(t('documents.upload.chooseFile'));
        return;
      }
      const s = uploadSpec(chosen);
      if (typeof s === 'string') {
        setError(s === 'file_type' ? t('documents.upload.badType') : t('documents.upload.badSize'));
        return;
      }
      file = chosen;
      spec = s;
    }
    setBusy(true);
    const result = await send<Schemas['DocumentWithUpload']>(
      'POST',
      `/api/v1/documents/${documentId}/versions`,
      { change_note: note || null, ...(spec ? { file: spec } : {}) },
    );
    if (!result.ok || !result.data) {
      setBusy(false);
      setError(
        result.code === 'draft_open'
          ? t('documents.draftOpen')
          : result.code === 'storage_unavailable'
            ? t('documents.upload.storageUnavailable')
            : describeError(t, result, t('documents.newVersionFailed')),
      );
      return;
    }
    if (file && result.data.upload) {
      // A failed transfer leaves the version waiting for its file; the page offers a retry.
      await putAndComplete(
        documentId,
        result.data.document.current_version_no,
        result.data.upload,
        file,
      );
    }
    setBusy(false);
    setOpen(false);
    router.refresh();
  }

  if (!open) {
    return (
      <div>
        <Button variant="outline" onClick={() => setOpen(true)} data-testid="new-version">
          {t('documents.newVersion')}
        </Button>
      </div>
    );
  }
  return (
    <form
      onSubmit={onSubmit}
      className="grid max-w-md gap-3 rounded-md border p-3"
      data-testid="new-version-form"
    >
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Field id="nv-note" label={t('documents.field.changeNote')}>
        <Input id="nv-note" name="change_note" maxLength={1000} />
      </Field>
      {kind === 'FILE' ? (
        <Field id="nv-file" label={t('documents.field.file')} hint={t('documents.field.fileHint')}>
          <Input id="nv-file" name="file" type="file" accept={UPLOAD_ACCEPT} required />
        </Field>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>
          {busy ? t('common.saving') : t('documents.startVersion')}
        </Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
          {t('documents.cancel')}
        </Button>
      </div>
    </form>
  );
}
