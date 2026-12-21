'use client';

import type { Schemas } from '@dpdp/shared-types';
import { Alert, Button, Input, Select, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { send } from '@/lib/client-api';
import { governanceError, newIdempotencyKey } from '@/lib/governance-client';
import { ASSET_TYPE_LABEL_KEY } from '@/lib/governance-labels';

type Option = { id: string; label: string };

/** Creates or edits one data asset. Plain descriptions of systems: no personal data belongs here. */
export function AssetForm({
  asset,
  categories,
  vendors,
  owners,
}: {
  asset?: Schemas['DataAsset'];
  categories: Option[];
  vendors: Option[];
  owners: Option[];
}) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const editing = Boolean(asset);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const text = (key: string) => String(form.get(key) ?? '').trim();
    // Blank means "none": null on edit (clears the value), left out on create.
    const optional = (key: string) => (text(key) === '' ? (editing ? null : undefined) : text(key));
    const body = {
      name: text('name'),
      asset_type: text('asset_type'),
      description: optional('description'),
      source: optional('source'),
      storage_location: optional('storage_location'),
      hosting_country_code: optional('hosting_country_code')?.toString().toUpperCase(),
      safeguards: optional('safeguards'),
      classification_id: optional('classification_id'),
      hosting_vendor_id: optional('hosting_vendor_id'),
      owner_user_id: optional('owner_user_id'),
      ...(editing ? { status: text('status') } : {}),
    };
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = asset
      ? await send('PATCH', `/api/v1/data-assets/${asset.id}`, body)
      : await send('POST', '/api/v1/data-assets', body, { 'Idempotency-Key': newIdempotencyKey() });
    setBusy(false);
    if (!result.ok) {
      setError(governanceError(t, result, t('governance.asset.notSaved')));
      return;
    }
    if (asset) {
      setNotice(t('governance.asset.saved'));
    } else {
      formElement.reset();
      setNotice(t('governance.asset.added'));
    }
    router.refresh();
  }

  const id = (name: string) => `asset-${asset?.id ?? 'new'}-${name}`;
  return (
    <form onSubmit={onSubmit} className="grid gap-4" data-testid="asset-form">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {notice ? (
        <Alert variant="success" data-testid="asset-saved">
          {notice}
        </Alert>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id={id('name')} label={t('governance.asset.name')}>
          <Input id={id('name')} name="name" required maxLength={200} defaultValue={asset?.name} />
        </Field>
        <Field id={id('type')} label={t('governance.asset.type')}>
          <Select
            id={id('type')}
            name="asset_type"
            defaultValue={asset?.asset_type ?? 'APPLICATION'}
          >
            {Object.entries(ASSET_TYPE_LABEL_KEY).map(([value, key]) => (
              <option key={value} value={value}>
                {t(key)}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          id={id('source')}
          label={t('governance.asset.source')}
          hint={t('governance.asset.sourceHint')}
        >
          <Input
            id={id('source')}
            name="source"
            maxLength={200}
            defaultValue={asset?.source ?? ''}
          />
        </Field>
        <Field id={id('location')} label={t('governance.asset.location')}>
          <Input
            id={id('location')}
            name="storage_location"
            maxLength={200}
            defaultValue={asset?.storage_location ?? ''}
          />
        </Field>
        <Field
          id={id('country')}
          label={t('governance.asset.country')}
          hint={t('governance.asset.countryHint')}
        >
          <Input
            id={id('country')}
            name="hosting_country_code"
            maxLength={2}
            pattern="[A-Za-z]{2}"
            defaultValue={asset?.hosting_country_code ?? ''}
          />
        </Field>
        <Field id={id('category')} label={t('governance.asset.category')}>
          <Select
            id={id('category')}
            name="classification_id"
            defaultValue={asset?.classification_id ?? ''}
          >
            <option value="">{t('governance.asset.none')}</option>
            {categories.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field id={id('vendor')} label={t('governance.asset.vendor')}>
          <Select
            id={id('vendor')}
            name="hosting_vendor_id"
            defaultValue={asset?.hosting_vendor_id ?? ''}
          >
            <option value="">{t('governance.asset.none')}</option>
            {vendors.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field id={id('owner')} label={t('governance.asset.owner')}>
          <Select id={id('owner')} name="owner_user_id" defaultValue={asset?.owner_user_id ?? ''}>
            <option value="">{t('governance.asset.noOwner')}</option>
            {owners.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </Select>
        </Field>
        {editing ? (
          <Field id={id('status')} label={t('governance.asset.status')}>
            <Select id={id('status')} name="status" defaultValue={asset?.status}>
              <option value="ACTIVE">{t('governance.asset.active')}</option>
              <option value="RETIRED">{t('governance.asset.retired')}</option>
            </Select>
          </Field>
        ) : null}
      </div>
      <Field id={id('description')} label={t('governance.asset.description')}>
        <Textarea
          id={id('description')}
          name="description"
          maxLength={2000}
          defaultValue={asset?.description ?? ''}
        />
      </Field>
      <Field
        id={id('safeguards')}
        label={t('governance.asset.safeguards')}
        hint={t('governance.asset.safeguardsHint')}
      >
        <Textarea
          id={id('safeguards')}
          name="safeguards"
          maxLength={2000}
          defaultValue={asset?.safeguards ?? ''}
        />
      </Field>
      <p className="text-xs text-muted-foreground">{t('governance.asset.note')}</p>
      <div>
        <Button type="submit" disabled={busy}>
          {busy
            ? t('governance.asset.saving')
            : editing
              ? t('governance.asset.saveChanges')
              : t('governance.asset.add')}
        </Button>
      </div>
    </form>
  );
}
