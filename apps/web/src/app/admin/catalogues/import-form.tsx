'use client';

import type { Schemas } from '@dpdp/shared-types';
import { Alert, Button, Input, Select, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type ChangeEvent, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { SOURCE_LOCALE } from '@/i18n/config';
import { describeError } from '@/lib/client-api';

/** The API's limit on the document (docs/CATALOGUE_FORMAT.md). */
const MAX_CHARS = 2_000_000;

type Format = 'json' | 'yaml';

/** A JSON document starts with `{`; anything else is read as YAML (which is also how the file is named). */
const guessFormat = (text: string): Format => (text.trimStart().startsWith('{') ? 'json' : 'yaml');

/**
 * Imports one catalogue document, unchanged, as a DRAFT. A document with problems is refused whole by
 * the API (422 invalid_catalogue) and every problem is listed here with its path; nothing is stored.
 */
export function ImportCatalogueForm() {
  const t = useT();
  const router = useRouter();
  const [content, setContent] = useState('');
  const [format, setFormat] = useState<Format>('yaml');
  const [formatChosen, setFormatChosen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<Array<{ path: string; message: string }>>([]);
  const [busy, setBusy] = useState(false);

  async function onFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setError(null);
    setIssues([]);
    // Characters can be up to 4 bytes; the API counts characters and has the final word.
    if (file.size > MAX_CHARS * 4) {
      setError(t('catalogues.fileTooLarge'));
      return;
    }
    const text = await file.text();
    setContent(text);
    const byName = /\.json$/i.test(file.name)
      ? 'json'
      : /\.ya?ml$/i.test(file.name)
        ? 'yaml'
        : guessFormat(text);
    setFormat(byName);
    setFormatChosen(true);
  }

  function onPaste(text: string) {
    setContent(text);
    if (!formatChosen) setFormat(guessFormat(text));
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setIssues([]);
    const response = await fetch('/api/v1/admin/catalogue/versions', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ format, content }),
    }).catch(() => null);
    if (!response) {
      setBusy(false);
      setError(t('errors.network'));
      return;
    }
    const parsed = (await response.json().catch(() => null)) as
      (Schemas['CatalogueVersionSummary'] & Partial<Schemas['CatalogueRejected']>) | null;
    if (!response.ok) {
      setBusy(false);
      const code = parsed?.error?.code ?? null;
      if (code === 'invalid_catalogue' && parsed?.issues?.length) {
        setError(t('catalogues.rejected', { n: parsed.issues.length }));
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
          t('catalogues.importFailed'),
        ),
      );
      return;
    }
    // Straight to the review page of the new draft.
    router.push(`/admin/catalogues/${parsed?.id ?? ''}`);
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4" data-testid="import-catalogue-form">
      {error ? (
        <Alert variant="destructive" data-testid="import-error">
          <div>{error}</div>
          {issues.length > 0 ? (
            <ul className="mt-2 list-disc pl-5 text-xs" data-testid="import-issues">
              {issues.map((i, n) => (
                <li key={n} data-testid="import-issue">
                  <span className="font-mono">{i.path}</span>
                  {i.message ? `: ${i.message}` : ''}
                </li>
              ))}
            </ul>
          ) : null}
        </Alert>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-[1fr_12rem]">
        <Field
          id="cat-file"
          label={t('catalogues.field.file')}
          hint={t('catalogues.field.fileHint')}
        >
          <Input id="cat-file" type="file" accept=".json,.yaml,.yml" onChange={onFile} />
        </Field>
        <Field id="cat-format" label={t('catalogues.field.format')}>
          <Select
            id="cat-format"
            value={format}
            onChange={(e) => {
              setFormat(e.target.value as Format);
              setFormatChosen(true);
            }}
          >
            <option value="yaml">{t('catalogues.field.formatYaml')}</option>
            <option value="json">{t('catalogues.field.formatJson')}</option>
          </Select>
        </Field>
      </div>
      <Field
        id="cat-content"
        label={t('catalogues.field.content')}
        hint={t('catalogues.field.contentHint')}
      >
        <Textarea
          id="cat-content"
          rows={14}
          className="font-mono text-xs"
          value={content}
          onChange={(e) => onPaste(e.target.value)}
          maxLength={MAX_CHARS}
          required
        />
      </Field>
      <div>
        <Button
          type="submit"
          disabled={busy || content.trim() === ''}
          data-testid="import-catalogue"
        >
          {busy ? t('catalogues.importing') : t('catalogues.import')}
        </Button>
      </div>
    </form>
  );
}
