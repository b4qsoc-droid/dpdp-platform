'use client';

import type { Schemas } from '@dpdp/shared-types';
import { Alert, Button, Checkbox, Input, Label } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';

/** View, approve (with the GRC confirmation), retire or delete one template version. */
export function VersionActions({
  versionId,
  status,
  mayManage,
}: {
  versionId: string;
  status: Schemas['TemplateStatus'];
  mayManage: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmGrc, setConfirmGrc] = useState(false);
  const [body, setBody] = useState<string | null>(null);

  async function act(name: string, method: 'POST' | 'DELETE', path: string, payload?: unknown) {
    setBusy(name);
    setError(null);
    const result = await send(method, path, payload);
    setBusy(null);
    if (!result.ok) {
      setError(describeError(t, result, t('templates.actionFailed')));
      return;
    }
    router.refresh();
  }
  async function view() {
    if (body !== null) {
      setBody(null);
      return;
    }
    setBusy('view');
    setError(null);
    const result = await send<Schemas['TemplateVersionDetail']>(
      'GET',
      `/api/v1/admin/templates/versions/${versionId}`,
    );
    setBusy(null);
    if (!result.ok || !result.data) {
      setError(describeError(t, result, t('templates.actionFailed')));
      return;
    }
    setBody(result.data.body);
  }

  return (
    <div className="grid gap-2">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={view} disabled={busy !== null}>
          {body !== null ? t('templates.hideText') : t('templates.viewText')}
        </Button>
        {mayManage && status === 'DRAFT' ? (
          <>
            <Checkbox
              id={`grc-${versionId}`}
              checked={confirmGrc}
              onChange={(e) => setConfirmGrc(e.target.checked)}
              data-testid="confirm-grc-approval"
            />
            <Label htmlFor={`grc-${versionId}`} className="font-normal">
              {t('templates.confirmGrc')}
            </Label>
            <Button
              size="sm"
              disabled={busy !== null || !confirmGrc}
              onClick={() =>
                act('approve', 'POST', `/api/v1/admin/templates/versions/${versionId}/approve`, {
                  confirm_grc_approval: true,
                })
              }
              data-testid="approve-template"
            >
              {t('templates.approve')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy !== null}
              onClick={() =>
                act('delete', 'DELETE', `/api/v1/admin/templates/versions/${versionId}`)
              }
            >
              {t('templates.deleteDraft')}
            </Button>
          </>
        ) : null}
        {mayManage && status === 'APPROVED' ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy !== null}
            onClick={() =>
              act('retire', 'POST', `/api/v1/admin/templates/versions/${versionId}/retire`)
            }
          >
            {t('templates.retire')}
          </Button>
        ) : null}
      </div>
      {body !== null ? (
        // The imported Markdown exactly as stored (and hashed), shown as plain text.
        <pre
          className="max-h-96 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 text-xs"
          data-testid="template-body"
        >
          {body}
        </pre>
      ) : null}
    </div>
  );
}

/** The control definitions a template supports. Informational: it never verifies a control. */
export function TemplateControlsForm({
  templateId,
  codes,
  mayManage,
}: {
  templateId: string;
  codes: string[];
  mayManage: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const raw = String(new FormData(event.currentTarget).get('codes') ?? '');
    setBusy(true);
    setError(null);
    const result = await send('PUT', `/api/v1/admin/templates/${templateId}/controls`, {
      control_codes: raw
        .split(/[\s,]+/)
        .map((c) => c.trim())
        .filter(Boolean),
    });
    setBusy(false);
    if (!result.ok) {
      setError(describeError(t, result, t('templates.actionFailed')));
      return;
    }
    router.refresh();
  }

  if (!mayManage) {
    return (
      <p className="text-sm">
        {codes.length > 0
          ? t('templates.mappedTo', { codes: codes.join(', ') })
          : t('templates.notMapped')}
      </p>
    );
  }
  return (
    <form onSubmit={onSubmit} className="grid gap-2" data-testid="template-controls-form">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Label htmlFor={`codes-${templateId}`}>{t('templates.field.controls')}</Label>
      <div className="flex flex-wrap gap-2">
        <Input
          id={`codes-${templateId}`}
          name="codes"
          defaultValue={codes.join(', ')}
          className="max-w-md"
        />
        <Button type="submit" size="sm" variant="outline" disabled={busy}>
          {t('templates.saveMapping')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t('templates.mappingHint')}</p>
    </form>
  );
}
