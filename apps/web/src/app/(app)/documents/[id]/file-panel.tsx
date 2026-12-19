'use client';

import type { Schemas } from '@dpdp/shared-types';
import { Alert, Badge, Button, Input } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { putAndComplete, uploadSpec } from '@/components/documents/upload';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';
import { SCAN_LABEL_KEY, UPLOAD_ACCEPT } from '@/lib/document-labels';

const SCAN_VARIANT: Record<
  Schemas['DocumentFile']['scan_status'],
  'success' | 'warning' | 'destructive' | 'secondary'
> = { PENDING: 'secondary', CLEAN: 'success', INFECTED: 'destructive', ERROR: 'warning' };

/**
 * An uploaded version's file: its malware-scan state, a retry while the upload is unfinished, and a
 * signed download link once the scan is CLEAN.
 */
export function FilePanel({
  documentId,
  version,
  mayUpload,
}: {
  documentId: string;
  version: Schemas['DocumentVersion'];
  mayUpload: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const file = version.file;
  if (!file) return null;

  async function retry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const chosen = new FormData(event.currentTarget).get('file');
    if (!(chosen instanceof File) || chosen.size === 0) {
      setError(t('documents.upload.chooseFile'));
      return;
    }
    const spec = uploadSpec(chosen);
    if (typeof spec === 'string') {
      setError(
        spec === 'file_type' ? t('documents.upload.badType') : t('documents.upload.badSize'),
      );
      return;
    }
    if (spec.size_bytes !== file!.size_bytes || spec.content_type !== file!.content_type) {
      setError(t('documents.upload.sameFile'));
      return;
    }
    setBusy(true);
    setError(null);
    const ticket = await send<Schemas['UploadTicket']>(
      'POST',
      `/api/v1/documents/${documentId}/versions/${version.version}/upload-url`,
    );
    if (!ticket.ok || !ticket.data) {
      setBusy(false);
      setError(
        ticket.code === 'storage_unavailable'
          ? t('documents.upload.storageUnavailable')
          : describeError(t, ticket, t('documents.upload.failed')),
      );
      return;
    }
    const done = await putAndComplete(documentId, version.version, ticket.data, chosen);
    setBusy(false);
    if (typeof done === 'string' || !done.ok) {
      setError(
        typeof done !== 'string' && done.code === 'file_type_mismatch'
          ? t('documents.upload.mismatch')
          : t('documents.upload.failed'),
      );
      return;
    }
    router.refresh();
  }

  async function download() {
    setError(null);
    const result = await send<Schemas['FileDownload']>(
      'GET',
      `/api/v1/documents/${documentId}/versions/${version.version}/file`,
    );
    if (!result.ok || !result.data) {
      setError(
        result.code === 'file_not_scanned'
          ? t('documents.err.fileNotScanned')
          : describeError(t, result, t('documents.downloadFailed')),
      );
      return;
    }
    window.location.assign(result.data.url);
  }

  return (
    <div className="grid gap-3" data-testid="file-panel">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">{file.file_name}</span>
        <span className="text-muted-foreground">
          {t('documents.sizeKb', { kb: Math.max(1, Math.round(file.size_bytes / 1024)) })}
        </span>
        {file.upload_completed ? (
          <Badge variant={SCAN_VARIANT[file.scan_status]} data-testid="scan-status">
            {t(SCAN_LABEL_KEY[file.scan_status])}
          </Badge>
        ) : (
          <Badge variant="warning" data-testid="upload-pending">
            {t('documents.upload.notFinished')}
          </Badge>
        )}
        {file.upload_completed && file.scan_status === 'CLEAN' ? (
          <Button size="sm" variant="outline" onClick={download} data-testid="download-file">
            {t('documents.downloadFile')}
          </Button>
        ) : null}
      </div>
      {file.upload_completed && file.scan_status === 'PENDING' ? (
        <p className="text-xs text-muted-foreground">{t('documents.scanPending')}</p>
      ) : null}
      {file.scan_status === 'INFECTED' ? (
        <Alert variant="destructive">{t('documents.scanInfected')}</Alert>
      ) : null}
      {file.scan_status === 'ERROR' ? (
        <Alert variant="warning">{t('documents.scanError')}</Alert>
      ) : null}
      {!file.upload_completed && mayUpload ? (
        <form onSubmit={retry} className="grid max-w-md gap-3" data-testid="retry-upload">
          <Field
            id="retry-file"
            label={t('documents.upload.retryLabel')}
            hint={t('documents.upload.retryHint')}
          >
            <Input id="retry-file" name="file" type="file" accept={UPLOAD_ACCEPT} required />
          </Field>
          <div>
            <Button type="submit" variant="outline" disabled={busy}>
              {busy ? t('documents.upload.uploading') : t('documents.upload.retry')}
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
