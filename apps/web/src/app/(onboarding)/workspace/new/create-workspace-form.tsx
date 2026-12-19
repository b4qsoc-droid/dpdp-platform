'use client';

import { Alert, Badge, Button, Card, CardContent, Checkbox, Input, Label } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useRef, useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';

const slugify = (value: string) =>
  value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

interface Dpa {
  id: string;
  title: string;
  version: string;
  body: string | null;
}

export function CreateWorkspaceForm({ dpa }: { dpa: Dpa }) {
  const t = useT();
  const router = useRouter();
  // Generated once, in the browser: a retry after a timeout reuses it, so the server returns the
  // workspace it already created instead of making a second one.
  const provisioningKey = useRef<string>(crypto.randomUUID());
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const created = await send<{ tenant: { id: string } }>('POST', '/api/v1/tenants', {
      name: name.trim(),
      slug,
      accept_dpa_document_id: dpa.id,
      provisioning_key: provisioningKey.current,
    });
    if (!created.ok || !created.data) {
      setBusy(false);
      setError(
        created.code === 'slug_taken' || created.status === 409
          ? t('workspaceNew.slugTaken')
          : describeError(t, created, t('workspaceNew.failed')),
      );
      return;
    }
    const selected = await send('PUT', '/api/v1/session/tenant', {
      tenant_id: created.data.tenant.id,
    });
    setBusy(false);
    if (!selected.ok) {
      setError(describeError(t, selected, t('workspaceNew.createdNotOpened')));
      return;
    }
    router.push('/workspace');
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Field id="name" label={t('workspaceNew.name')}>
        <Input
          id="name"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (!slugTouched) setSlug(slugify(e.target.value));
          }}
          required
          minLength={2}
          maxLength={120}
          autoComplete="organization"
        />
      </Field>
      <Field id="slug" label={t('workspaceNew.slug')} hint={t('workspaceNew.slugHint')}>
        <Input
          id="slug"
          value={slug}
          onChange={(e) => {
            setSlugTouched(true);
            setSlug(slugify(e.target.value));
          }}
          required
          minLength={3}
          maxLength={40}
          pattern="[a-z0-9]+(-[a-z0-9]+)*"
          aria-describedby="slug-hint"
        />
      </Field>
      <Card>
        <CardContent className="grid gap-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">{dpa.title}</h2>
            <Badge variant="secondary">{t('terms.version', { version: dpa.version })}</Badge>
          </div>
          <pre
            tabIndex={0}
            aria-label={t('terms.textLabel', { title: dpa.title })}
            className="max-h-56 overflow-auto whitespace-pre-wrap rounded-md border bg-muted/40 p-3 font-sans text-sm"
            data-testid="agreement-DPA"
          >
            {dpa.body ?? t('terms.notStored')}
          </pre>
          <div className="flex items-start gap-2">
            <Checkbox
              id="accept-dpa"
              checked={accepted}
              onChange={(e) => setAccepted(e.target.checked)}
              className="mt-0.5"
            />
            <Label htmlFor="accept-dpa" className="font-normal leading-snug">
              {t('workspaceNew.acceptDpa', { title: dpa.title })}
            </Label>
          </div>
        </CardContent>
      </Card>
      <Button
        type="submit"
        disabled={!accepted || busy || slug.length < 3 || name.trim().length < 2}
      >
        {busy ? t('workspaceNew.creating') : t('workspaceNew.submit')}
      </Button>
    </form>
  );
}
