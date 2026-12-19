'use client';

import type { Schemas } from '@dpdp/shared-types';
import { Alert, Badge, Button, Card, CardContent, Checkbox, Label } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';

type Version = Schemas['AgreementVersion'];

export function TermsForm({
  documents,
}: {
  documents: { version: Version; body: string | null }[];
}) {
  const t = useT();
  const router = useRouter();
  const [accepted, setAccepted] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const all = documents.every((d) => accepted.has(d.version.agreement_document_id));

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const result = await send('POST', '/api/v1/terms/accept', {
      agreement_document_ids: documents.map((d) => d.version.agreement_document_id),
    });
    setBusy(false);
    if (!result.ok) {
      setError(describeError(t, result, t('terms.failed')));
      return;
    }
    router.push('/');
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {documents.map(({ version, body }) => {
        const id = version.agreement_document_id;
        return (
          <Card key={id}>
            <CardContent className="grid gap-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">{version.title}</h2>
                <Badge variant="secondary">
                  {t('terms.version', { version: version.version })}
                </Badge>
              </div>
              {/* Plain text only: the agreement is rendered as text, never as HTML. */}
              <pre
                tabIndex={0}
                aria-label={t('terms.textLabel', { title: version.title })}
                className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md border bg-muted/40 p-3 font-sans text-sm"
                data-testid={`agreement-${version.type}`}
              >
                {body ?? t('terms.notStored')}
              </pre>
              <div className="flex items-center gap-2">
                <Checkbox
                  id={`accept-${id}`}
                  checked={accepted.has(id)}
                  onChange={(e) => {
                    const next = new Set(accepted);
                    if (e.target.checked) next.add(id);
                    else next.delete(id);
                    setAccepted(next);
                  }}
                />
                <Label htmlFor={`accept-${id}`} className="font-normal">
                  {t('terms.accept', { title: version.title })}
                </Label>
              </div>
            </CardContent>
          </Card>
        );
      })}
      <Button type="submit" disabled={!all || busy}>
        {busy ? t('common.saving') : t('terms.submit')}
      </Button>
    </form>
  );
}
