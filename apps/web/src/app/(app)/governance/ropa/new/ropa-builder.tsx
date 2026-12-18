'use client';

import { Alert, Button, Checkbox, Input, Label, Select, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { send } from '@/lib/client-api';
import { dateToIso, governanceError, newIdempotencyKey } from '@/lib/governance-client';
import { LAWFUL_GROUND_LABEL, clauseLabel } from '@/lib/governance-labels';

type Option = { id: string; label: string };
const CLAUSES = ['S7_A', 'S7_B', 'S7_C', 'S7_D', 'S7_E', 'S7_F', 'S7_G', 'S7_H', 'S7_I'] as const;
const RECIPIENT_TYPES = [
  ['DATA_PROCESSOR', 'Data processor'],
  ['DATA_FIDUCIARY', 'Data fiduciary'],
  ['GOVERNMENT_AUTHORITY', 'Government authority'],
  ['INTERNAL_TEAM', 'Internal team'],
  ['OTHER', 'Other'],
] as const;

const list = (value: string) =>
  value
    .split(/[,;\n]/)
    .map((v) => v.trim())
    .filter(Boolean);

export function RopaBuilder({
  assets,
  recipients,
  rules,
}: {
  assets: Option[];
  recipients: Option[];
  rules: Option[];
}) {
  const router = useRouter();
  const [ground, setGround] = useState<'CONSENT' | 'LEGITIMATE_USE'>('CONSENT');
  const [crossBorder, setCrossBorder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (key: string) => String(form.get(key) ?? '').trim();
    const blank = <T,>(v: T | '') => (v === '' ? undefined : v);
    const review = text('next_review_at');
    setBusy(true);
    setError(null);
    const result = await send<{ id: string }>(
      'POST',
      '/api/v1/ropa',
      {
        name: text('name'),
        description: blank(text('description')),
        purpose_id: text('purpose_id'),
        lawful_ground: ground,
        ...(ground === 'LEGITIMATE_USE'
          ? { legitimate_use_clause: text('legitimate_use_clause') || undefined }
          : {}),
        ground_rationale: blank(text('ground_rationale')),
        data_principal_categories: list(text('categories')),
        involves_children_data: form.get('children') === 'on',
        involves_cross_border: crossBorder,
        cross_border_country_codes: crossBorder ? list(text('countries').toUpperCase()) : [],
        retention_rule_id: blank(text('retention_rule_id')),
        next_review_at: review ? dateToIso(review) : undefined,
        data_asset_ids: form.getAll('data_asset_ids').map(String),
        recipient_ids: form.getAll('recipient_ids').map(String),
      },
      { 'Idempotency-Key': newIdempotencyKey() },
    );
    setBusy(false);
    if (!result.ok) {
      setError(governanceError(result, 'The record was not saved.'));
      return;
    }
    router.push('/governance/ropa');
    router.refresh();
  }

  return (
    <div className="grid gap-6">
      <form onSubmit={onSubmit} className="grid gap-5" data-testid="ropa-form">
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="ropa-name" label="Name of the processing activity">
            <Input id="ropa-name" name="name" required maxLength={200} />
          </Field>
          <Field
            id="ropa-purpose"
            label="Purpose (id)"
            hint="The id of a purpose defined in the consent module. A list to pick from is not available here yet."
          >
            <Input
              id="ropa-purpose"
              name="purpose_id"
              required
              pattern="[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
              autoComplete="off"
            />
          </Field>
          <Field id="ropa-ground" label="Lawful ground">
            <Select
              id="ropa-ground"
              value={ground}
              onChange={(e) => setGround(e.target.value as typeof ground)}
            >
              {Object.entries(LAWFUL_GROUND_LABEL).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          {ground === 'LEGITIMATE_USE' ? (
            <Field
              id="ropa-clause"
              label="Section 7 clause"
              hint="Which clause applies is confirmed by your legal owner; this only records it."
            >
              <Select id="ropa-clause" name="legitimate_use_clause" required defaultValue="">
                <option value="" disabled>
                  Choose a clause
                </option>
                {CLAUSES.map((c) => (
                  <option key={c} value={c}>
                    {clauseLabel(c)}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          <Field id="ropa-retention" label="Retention rule">
            <Select id="ropa-retention" name="retention_rule_id" defaultValue="">
              <option value="">None</option>
              {rules.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            id="ropa-categories"
            label="Data principal categories"
            hint="Separate with commas, e.g. customers, employees."
          >
            <Input id="ropa-categories" name="categories" />
          </Field>
          <Field id="ropa-review" label="Next review (optional)">
            <Input id="ropa-review" name="next_review_at" type="date" />
          </Field>
        </div>
        <Field id="ropa-description" label="Description">
          <Textarea id="ropa-description" name="description" maxLength={2000} />
        </Field>
        <Field id="ropa-rationale" label="Rationale for the ground (optional)">
          <Textarea id="ropa-rationale" name="ground_rationale" maxLength={2000} />
        </Field>

        <fieldset className="grid gap-2" data-testid="asset-choices">
          <legend className="text-sm font-medium">
            Systems that hold the data (choose at least one)
          </legend>
          {assets.length === 0 ? (
            <p className="text-sm text-muted-foreground">No active assets in the inventory.</p>
          ) : (
            assets.map((a) => (
              <div key={a.id} className="flex items-center gap-2 text-sm">
                <Checkbox id={`asset-${a.id}`} name="data_asset_ids" value={a.id} />
                <Label htmlFor={`asset-${a.id}`}>{a.label}</Label>
              </div>
            ))
          )}
        </fieldset>

        <fieldset className="grid gap-2" data-testid="recipient-choices">
          <legend className="text-sm font-medium">Processors and other recipients</legend>
          {recipients.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No recipients recorded yet. Add one below, then choose it here.
            </p>
          ) : (
            recipients.map((r) => (
              <div key={r.id} className="flex items-center gap-2 text-sm">
                <Checkbox id={`rcpt-${r.id}`} name="recipient_ids" value={r.id} />
                <Label htmlFor={`rcpt-${r.id}`}>{r.label}</Label>
              </div>
            ))
          )}
        </fieldset>

        <fieldset className="grid gap-3">
          <legend className="text-sm font-medium">Processing involving children</legend>
          <div className="flex items-center gap-2 text-sm">
            <Checkbox id="ropa-children" name="children" />
            <Label htmlFor="ropa-children">This activity involves children&apos;s data</Label>
          </div>
        </fieldset>

        <fieldset className="grid gap-3">
          <legend className="text-sm font-medium">Transfers</legend>
          <div className="flex items-center gap-2 text-sm">
            <Checkbox
              id="ropa-cross"
              checked={crossBorder}
              onChange={(e) => setCrossBorder(e.target.checked)}
            />
            <Label htmlFor="ropa-cross">Data is transferred outside India</Label>
          </div>
          {crossBorder ? (
            <Field
              id="ropa-countries"
              label="Destination countries (2-letter codes)"
              hint="Separate with commas, e.g. US, SG."
            >
              <Input id="ropa-countries" name="countries" required />
            </Field>
          ) : null}
        </fieldset>

        <div>
          <Button type="submit" disabled={busy}>
            {busy ? 'Saving…' : 'Save record'}
          </Button>
        </div>
      </form>

      <RecipientForm />
    </div>
  );
}

/** Adds a processor or other recipient; the page reloads so it shows up in the list above. */
function RecipientForm() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const country = String(form.get('country_code') ?? '')
      .trim()
      .toUpperCase();
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await send(
      'POST',
      '/api/v1/recipients',
      {
        name: String(form.get('name')).trim(),
        recipient_type: String(form.get('recipient_type')),
        ...(country ? { country_code: country } : {}),
      },
      { 'Idempotency-Key': newIdempotencyKey() },
    );
    setBusy(false);
    if (!result.ok) {
      setError(governanceError(result, 'The recipient was not added.'));
      return;
    }
    formElement.reset();
    setNotice('Recipient added. Choose it in the list above.');
    router.refresh();
  }

  return (
    <form
      onSubmit={onSubmit}
      className="grid gap-4 rounded-md border p-4 sm:grid-cols-[1fr_14rem_8rem_auto] sm:items-end"
      data-testid="recipient-form"
      aria-label="Add a recipient"
    >
      <h2 className="text-sm font-medium sm:col-span-4">Add a processor or recipient</h2>
      {error ? (
        <div className="sm:col-span-4">
          <Alert variant="destructive">{error}</Alert>
        </div>
      ) : null}
      {notice ? (
        <div className="sm:col-span-4">
          <Alert variant="success">{notice}</Alert>
        </div>
      ) : null}
      <Field id="rcpt-name" label="Name">
        <Input id="rcpt-name" name="name" required maxLength={200} />
      </Field>
      <Field id="rcpt-type" label="Type">
        <Select id="rcpt-type" name="recipient_type" defaultValue="DATA_PROCESSOR">
          {RECIPIENT_TYPES.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
      </Field>
      <Field id="rcpt-country" label="Country">
        <Input id="rcpt-country" name="country_code" maxLength={2} pattern="[A-Za-z]{2}" />
      </Field>
      <Button type="submit" variant="outline" disabled={busy}>
        {busy ? 'Adding…' : 'Add recipient'}
      </Button>
    </form>
  );
}
