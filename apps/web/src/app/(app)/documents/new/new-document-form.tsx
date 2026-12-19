'use client';

import type { Schemas } from '@dpdp/shared-types';
import { Alert, Button, EmptyState, Input, Select, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { putAndComplete, uploadSpec, type UploadProblem } from '@/components/documents/upload';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { describeError, send, type ClientResult } from '@/lib/client-api';
import { dayToIso, UPLOAD_ACCEPT } from '@/lib/document-labels';

type Mode = 'template' | 'upload';
type Member = { id: string; name: string };

export function NewDocumentForm({
  templates,
  members,
}: {
  templates: Schemas['ApprovedTemplate'][];
  members: Member[];
}) {
  const t = useT();
  const router = useRouter();
  const [mode, setMode] = useState<Mode>(templates.length > 0 ? 'template' : 'upload');
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const chosen = templates.find((tpl) => tpl.id === templateId) ?? null;

  function problem(p: UploadProblem): string {
    return p === 'file_type'
      ? t('documents.upload.badType')
      : p === 'file_size'
        ? t('documents.upload.badSize')
        : t('documents.upload.failed');
  }
  function apiError(result: ClientResult<unknown>, fallback: string): string {
    if (result.code === 'storage_unavailable') return t('documents.upload.storageUnavailable');
    if (result.code === 'file_type_mismatch') return t('documents.upload.mismatch');
    if (result.status === 404 && mode === 'template') return t('documents.templateGone');
    return describeError(t, result, fallback);
  }

  const optional = (form: FormData, name: string) => {
    const v = String(form.get(name) ?? '').trim();
    return v ? v : undefined;
  };

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError(null);
    const owner = optional(form, 'owner') ?? null;
    const effective = dayToIso(String(form.get('effective') ?? ''));
    const review = dayToIso(String(form.get('review') ?? ''));

    if (mode === 'template') {
      if (!chosen) return;
      setBusy(true);
      const result = await send<Schemas['DocumentDetail']>('POST', '/api/v1/documents', {
        template_id: chosen.id,
        title: optional(form, 'title'),
        owner_user_id: owner,
        responsible_owner: optional(form, 'responsible_owner'),
        scope: optional(form, 'scope'),
        references: optional(form, 'references'),
        effective_at: effective,
        review_due_at: review,
      });
      setBusy(false);
      if (!result.ok || !result.data) {
        setError(apiError(result, t('documents.generateFailed')));
        return;
      }
      router.push(`/documents/${result.data.id}`);
      return;
    }

    const file = form.get('file');
    if (!(file instanceof File) || file.size === 0) {
      setError(t('documents.upload.chooseFile'));
      return;
    }
    const spec = uploadSpec(file);
    if (typeof spec === 'string') {
      setError(problem(spec));
      return;
    }
    setBusy(true);
    const created = await send<Schemas['DocumentWithUpload']>('POST', '/api/v1/documents/uploads', {
      title: String(form.get('title') ?? '').trim(),
      document_type: String(form.get('document_type') ?? '').trim(),
      owner_user_id: owner,
      effective_at: effective,
      review_due_at: review,
      file: spec,
    });
    if (!created.ok || !created.data?.upload) {
      setBusy(false);
      setError(apiError(created, t('documents.upload.failed')));
      return;
    }
    const doc = created.data.document;
    const done = await putAndComplete(doc.id, doc.current_version_no, created.data.upload, file);
    setBusy(false);
    if (typeof done === 'string' || !done.ok) {
      // The document exists; its page offers to retry the upload.
      router.push(`/documents/${doc.id}?upload=retry`);
      return;
    }
    router.push(`/documents/${doc.id}`);
  }

  return (
    <form onSubmit={onSubmit} className="grid max-w-2xl gap-4" data-testid="new-document-form">
      {error ? (
        <Alert variant="destructive" data-testid="new-document-error">
          {error}
        </Alert>
      ) : null}

      <fieldset className="flex flex-wrap gap-4 text-sm">
        <legend className="sr-only">{t('documents.source')}</legend>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name="mode"
            value="template"
            checked={mode === 'template'}
            disabled={templates.length === 0}
            onChange={() => setMode('template')}
          />
          {t('documents.fromTemplate')}
        </label>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name="mode"
            value="upload"
            checked={mode === 'upload'}
            onChange={() => setMode('upload')}
          />
          {t('documents.uploadOwn')}
        </label>
      </fieldset>

      {mode === 'template' ? (
        templates.length === 0 ? (
          <EmptyState title={t('documents.noTemplates')}>
            <span data-testid="no-templates">{t('documents.noTemplatesHint')}</span>
          </EmptyState>
        ) : (
          <>
            <Field id="doc-template" label={t('documents.template')}>
              <Select
                id="doc-template"
                name="template"
                value={templateId}
                onChange={(e) => setTemplateId(e.target.value)}
              >
                {templates.map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>
                    {t('documents.templateOption', {
                      code: tpl.code,
                      title: tpl.title,
                      version: tpl.version.version,
                    })}
                  </option>
                ))}
              </Select>
            </Field>
            {chosen?.description ? (
              <p className="text-sm text-muted-foreground">{chosen.description}</p>
            ) : null}
            {chosen && chosen.control_codes.length > 0 ? (
              <p className="text-xs text-muted-foreground" data-testid="template-controls">
                {t('documents.templateControls', { codes: chosen.control_codes.join(', ') })}
              </p>
            ) : null}
            <Field
              id="doc-title"
              label={t('documents.field.title')}
              hint={t('documents.field.titleHint')}
            >
              <Input id="doc-title" name="title" maxLength={200} />
            </Field>
            <Field
              id="doc-responsible"
              label={t('documents.field.responsibleOwner')}
              hint={t('documents.field.responsibleOwnerHint')}
            >
              <Input id="doc-responsible" name="responsible_owner" maxLength={200} />
            </Field>
            <Field
              id="doc-scope"
              label={t('documents.field.scope')}
              hint={t('documents.field.placeholderHint')}
            >
              <Textarea id="doc-scope" name="scope" rows={3} maxLength={4000} />
            </Field>
            <Field
              id="doc-references"
              label={t('documents.field.references')}
              hint={t('documents.field.placeholderHint')}
            >
              <Textarea id="doc-references" name="references" rows={3} maxLength={4000} />
            </Field>
          </>
        )
      ) : (
        <>
          <Field id="doc-title" label={t('documents.field.title')}>
            <Input id="doc-title" name="title" required maxLength={200} />
          </Field>
          <Field
            id="doc-type"
            label={t('documents.field.documentType')}
            hint={t('documents.field.documentTypeHint')}
          >
            <Input id="doc-type" name="document_type" required maxLength={80} />
          </Field>
          <Field
            id="doc-file"
            label={t('documents.field.file')}
            hint={t('documents.field.fileHint')}
          >
            <Input id="doc-file" name="file" type="file" accept={UPLOAD_ACCEPT} required />
          </Field>
        </>
      )}

      <Field
        id="doc-owner"
        label={t('documents.field.owner')}
        hint={t('documents.field.ownerHint')}
      >
        <Select id="doc-owner" name="owner" defaultValue="">
          <option value="">{t('common.unassigned')}</option>
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </Select>
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="doc-effective" label={t('documents.field.effective')}>
          <Input id="doc-effective" name="effective" type="date" />
        </Field>
        <Field
          id="doc-review"
          label={t('documents.field.review')}
          hint={t('documents.field.reviewHint')}
        >
          <Input id="doc-review" name="review" type="date" />
        </Field>
      </div>

      <div>
        <Button
          type="submit"
          disabled={busy || (mode === 'template' && !chosen)}
          data-testid="create-document"
        >
          {busy
            ? t('common.saving')
            : mode === 'template'
              ? t('documents.generate')
              : t('documents.upload.submit')}
        </Button>
      </div>
    </form>
  );
}
