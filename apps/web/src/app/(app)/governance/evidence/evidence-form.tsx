'use client';

import { Alert, Button, Checkbox, Input, Label, Select, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { send } from '@/lib/client-api';
import { dateToIso, governanceError, newIdempotencyKey, sha256Hex } from '@/lib/governance-client';

type Option = { id: string; label: string };
type EvidenceKind = 'FILE' | 'URL' | 'ATTESTATION' | 'SYSTEM_RECORD';

interface Started {
  file_object_id: string;
  upload: { method: 'PUT'; url: string; headers: Record<string, string> };
}

/**
 * Adds one evidence item. A file is hashed in the browser, registered with the API (which answers
 * with a signed URL for private quarantine storage), sent straight to storage from this page, and
 * only then attached. The server re-checks size, content type and hash before it accepts it.
 */
export function EvidenceForm({ controls }: { controls: Option[] }) {
  const router = useRouter();
  const [kind, setKind] = useState<EvidenceKind>('FILE');
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const busy = step !== null;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const text = (key: string) => String(form.get(key) ?? '').trim();
    setError(null);
    setNotice(null);

    let fileObjectId: string | undefined;
    if (kind === 'FILE') {
      const file = form.get('file');
      if (!(file instanceof File) || file.size === 0) {
        setError('Choose a file to upload.');
        return;
      }
      setStep('Preparing the file…');
      const sha256 = await sha256Hex(file);
      setStep('Registering the upload…');
      const started = await send<Started>('POST', '/api/v1/evidence/uploads', {
        file_name: file.name,
        size_bytes: file.size,
        sha256,
      });
      if (!started.ok || !started.data) {
        setStep(null);
        setError(governanceError(started, 'The upload could not be started.'));
        return;
      }
      setStep('Sending the file to storage…');
      try {
        const put = await fetch(started.data.upload.url, {
          method: started.data.upload.method,
          headers: started.data.upload.headers,
          body: file,
        });
        if (!put.ok) throw new Error(String(put.status));
      } catch {
        setStep(null);
        setError(
          'The file could not be sent to storage. Check your connection and try again. If this keeps happening, storage may not allow uploads from this site.',
        );
        return;
      }
      fileObjectId = started.data.file_object_id;
    }

    setStep('Saving the evidence…');
    const expires = text('expires_at');
    const result = await send(
      'POST',
      '/api/v1/evidence',
      {
        title: text('title'),
        description: text('description') || undefined,
        evidence_type: kind,
        ...(fileObjectId ? { file_object_id: fileObjectId } : {}),
        ...(kind === 'URL' ? { url: text('url') } : {}),
        source: text('source'),
        collected_at: dateToIso(text('collected_at')),
        scope_description: text('scope') || undefined,
        expires_at: expires ? dateToIso(expires) : undefined,
        links: form.getAll('control_ids').map((id) => ({ control_id: String(id) })),
      },
      { 'Idempotency-Key': newIdempotencyKey() },
    );
    setStep(null);
    if (!result.ok) {
      setError(governanceError(result, 'The evidence was not saved.'));
      return;
    }
    formElement.reset();
    setNotice(
      kind === 'FILE'
        ? 'Saved. The file is pending scan: it cannot be approved or downloaded until it has been scanned.'
        : 'Saved. It now waits for review.',
    );
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4" data-testid="evidence-form">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {step ? <Alert variant="info">{step}</Alert> : null}
      {notice ? (
        <Alert variant="success" data-testid="evidence-saved">
          {notice}
        </Alert>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="ev-title" label="Title">
          <Input id="ev-title" name="title" required maxLength={200} />
        </Field>
        <Field id="ev-kind" label="Kind of evidence">
          <Select
            id="ev-kind"
            value={kind}
            onChange={(e) => setKind(e.target.value as EvidenceKind)}
          >
            <option value="FILE">File upload</option>
            <option value="URL">Link (URL)</option>
            <option value="ATTESTATION">Attestation</option>
            <option value="SYSTEM_RECORD">System record</option>
          </Select>
        </Field>
        {kind === 'FILE' ? (
          <Field
            id="ev-file"
            label="File"
            hint="PDF, PNG, JPG, DOCX, XLSX, PPTX, CSV or TXT, up to 25 MB."
          >
            <Input id="ev-file" name="file" type="file" required />
          </Field>
        ) : null}
        {kind === 'URL' ? (
          <Field id="ev-url" label="Address (http or https)">
            <Input id="ev-url" name="url" type="url" required maxLength={2048} />
          </Field>
        ) : null}
        <Field id="ev-source" label="Source" hint="Where it came from, e.g. manual upload.">
          <Input id="ev-source" name="source" required maxLength={200} />
        </Field>
        <Field id="ev-collected" label="Date collected">
          <Input id="ev-collected" name="collected_at" type="date" required />
        </Field>
        <Field id="ev-expires" label="Expires (optional)">
          <Input id="ev-expires" name="expires_at" type="date" />
        </Field>
      </div>
      <Field id="ev-scope" label="Scope" hint="What this evidence covers.">
        <Textarea id="ev-scope" name="scope" maxLength={1000} />
      </Field>
      <Field id="ev-description" label="Description (optional)">
        <Textarea id="ev-description" name="description" maxLength={2000} />
      </Field>
      <fieldset className="grid gap-2" data-testid="control-choices">
        <legend className="text-sm font-medium">Controls this evidence supports</legend>
        {controls.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No controls to link: start an assessment under Compliance first, or your role cannot
            read controls. You can link evidence later.
          </p>
        ) : (
          controls.map((c) => (
            <div key={c.id} className="flex items-center gap-2 text-sm">
              <Checkbox id={`ctl-${c.id}`} name="control_ids" value={c.id} />
              <Label htmlFor={`ctl-${c.id}`}>{c.label}</Label>
            </div>
          ))
        )}
      </fieldset>
      <div>
        <Button type="submit" disabled={busy}>
          {busy ? 'Working…' : 'Add evidence'}
        </Button>
      </div>
    </form>
  );
}
