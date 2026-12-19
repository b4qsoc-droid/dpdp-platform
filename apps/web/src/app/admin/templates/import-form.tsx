'use client';

import type { Schemas } from '@dpdp/shared-types';
import { Alert, Button, Input, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type ChangeEvent, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { SOURCE_LOCALE } from '@/i18n/config';
import { describeError } from '@/lib/client-api';

const MAX_BODY = 200000;

/** Imports one template version: the GRC owner's Markdown, unchanged, as a DRAFT. */
export function ImportTemplateForm() {
  const t = useT();
  const router = useRouter();
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<Array<{ path: string; message: string }>>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_BODY * 4) {
      setError(t('templates.fileTooLarge'));
      return;
    }
    setBody(await file.text());
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    setBusy(true);
    setError(null);
    setIssues([]);
    setNotice(null);
    const codes = String(form.get('control_codes') ?? '')
      .split(/[\s,]+/)
      .map((c) => c.trim())
      .filter(Boolean);
    const description = String(form.get('description') ?? '').trim();
    const response = await fetch('/api/v1/admin/templates', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: String(form.get('code') ?? '').trim(),
        title: String(form.get('title') ?? '').trim(),
        category: String(form.get('category') ?? '').trim(),
        description: description || null,
        control_codes: codes,
        body,
      }),
    }).catch(() => null);
    setBusy(false);
    if (!response) {
      setError(t('errors.network'));
      return;
    }
    const parsed = (await response.json().catch(() => null)) as
      (Schemas['ImportTemplateResponse'] & Partial<Schemas['TemplateRejected']>) | null;
    if (!response.ok) {
      const code = parsed?.error?.code ?? null;
      if (parsed?.issues?.length) {
        setError(t('templates.rejected'));
        // The API explains each problem in English; outside English only the paths are shown.
        setIssues(
          parsed.issues.map((i) => ({
            path: i.path,
            message: t.locale === SOURCE_LOCALE ? i.message : '',
          })),
        );
        return;
      }
      setError(
        describeError(
          t,
          {
            ok: false,
            status: response.status,
            data: null,
            code,
            message: parsed?.error?.message ?? null,
          },
          t('templates.importFailed'),
        ),
      );
      return;
    }
    setNotice(
      t('templates.importedNotice', {
        code: parsed?.template.code ?? '',
        n: parsed?.version.version ?? 0,
      }),
    );
    formEl.reset();
    setBody('');
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4" data-testid="import-template-form">
      {error ? (
        <Alert variant="destructive" data-testid="import-error">
          <div>{error}</div>
          {issues.length > 0 ? (
            <ul className="mt-2 list-disc pl-5 text-xs" data-testid="import-issues">
              {issues.map((i, n) => (
                <li key={n}>
                  <span className="font-mono">{i.path}</span>
                  {i.message ? `: ${i.message}` : ''}
                </li>
              ))}
            </ul>
          ) : null}
        </Alert>
      ) : null}
      {notice ? <Alert data-testid="import-notice">{notice}</Alert> : null}
      <div className="grid gap-4 sm:grid-cols-3">
        <Field id="tpl-code" label={t('templates.field.code')} hint={t('templates.field.codeHint')}>
          <Input
            id="tpl-code"
            name="code"
            required
            maxLength={64}
            pattern="[A-Za-z0-9][A-Za-z0-9._\-]{0,63}"
          />
        </Field>
        <Field id="tpl-title" label={t('templates.field.title')}>
          <Input id="tpl-title" name="title" required maxLength={200} />
        </Field>
        <Field id="tpl-category" label={t('templates.field.category')}>
          <Input id="tpl-category" name="category" required maxLength={80} />
        </Field>
      </div>
      <Field id="tpl-description" label={t('templates.field.description')}>
        <Input id="tpl-description" name="description" maxLength={2000} />
      </Field>
      <Field
        id="tpl-controls"
        label={t('templates.field.controls')}
        hint={t('templates.field.controlsHint')}
      >
        <Input id="tpl-controls" name="control_codes" />
      </Field>
      <Field id="tpl-file" label={t('templates.field.file')} hint={t('templates.field.fileHint')}>
        <Input id="tpl-file" type="file" accept=".md,.markdown,.txt" onChange={onFile} />
      </Field>
      <Field id="tpl-body" label={t('templates.field.body')} hint={t('templates.field.bodyHint')}>
        <Textarea
          id="tpl-body"
          name="body"
          rows={12}
          className="font-mono text-xs"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          maxLength={MAX_BODY}
          required
        />
      </Field>
      <div>
        <Button type="submit" disabled={busy} data-testid="import-template">
          {busy ? t('templates.importing') : t('templates.import')}
        </Button>
      </div>
    </form>
  );
}
