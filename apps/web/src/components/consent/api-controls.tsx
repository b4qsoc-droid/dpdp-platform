'use client';

import { Alert, Button, Checkbox, Input, Select, Textarea } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';

export interface FieldDef {
  name: string; // a dotted name ("branding.primary_color") builds a nested object
  label: string;
  type?: 'text' | 'textarea' | 'select' | 'number' | 'checkboxes' | 'email' | 'datetime';
  options?: { value: string; label: string }[];
  required?: boolean;
  hint?: string;
  defaultValue?: string | string[];
  maxLength?: number;
  minLength?: number;
  /** Send `null` when left empty (otherwise an empty optional field is left out). */
  nullable?: boolean;
}

export interface RevealDef {
  key: string;
  label: string;
}

type Json = Record<string, unknown>;

function put(target: Json, dotted: string, value: unknown) {
  const parts = dotted.split('.');
  let cursor = target;
  for (const part of parts.slice(0, -1)) {
    cursor = (cursor[part] ??= {}) as Json;
  }
  cursor[parts[parts.length - 1]!] = value;
}

function build(fields: FieldDef[], form: FormData, fixed: Json): Json {
  const body: Json = { ...fixed };
  for (const f of fields) {
    if (f.type === 'checkboxes') {
      put(body, f.name, form.getAll(f.name).map(String));
      continue;
    }
    const raw = String(form.get(f.name) ?? '').trim();
    if (!raw) {
      if (f.nullable) put(body, f.name, null);
      continue;
    }
    if (f.type === 'number') put(body, f.name, Number(raw));
    else if (f.type === 'datetime') put(body, f.name, new Date(`${raw}:00Z`).toISOString());
    else put(body, f.name, raw);
  }
  // Drop nested objects that ended up empty (for example branding with no colours).
  for (const [k, v] of Object.entries(body)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0) {
      delete body[k];
    }
  }
  return body;
}

/** A value the server shows only once, with a copy button. */
export function OneTimeValues({
  values,
  onDismiss,
}: {
  values: { label: string; value: string }[];
  onDismiss: () => void;
}) {
  const t = useT();
  const [copied, setCopied] = useState<string | null>(null);
  return (
    <Alert variant="warning" data-testid="one-time-values" className="grid gap-3">
      <p className="font-medium">{t('consent.shared.copyThisNowItIs')}</p>
      {values.map((v) => (
        <div key={v.label} className="grid gap-1">
          <span className="text-xs font-medium">{v.label}</span>
          <div className="flex flex-wrap items-center gap-2">
            <code
              className="break-all rounded bg-card px-2 py-1 text-xs"
              data-testid={`one-time-${v.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
            >
              {v.value}
            </code>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                void navigator.clipboard?.writeText(v.value).then(() => setCopied(v.label));
              }}
              aria-label={t('consent.shared.copyValue', { label: v.label })}
            >
              {copied === v.label ? t('consent.shared.copied') : t('consent.shared.copy')}
            </Button>
          </div>
        </div>
      ))}
      <div>
        <Button size="sm" variant="secondary" onClick={onDismiss}>
          {t('consent.shared.iHaveStoredIt')}
        </Button>
      </div>
    </Alert>
  );
}

export interface ApiFormProps {
  path: string;
  method?: 'POST' | 'PUT' | 'PATCH';
  fields?: FieldDef[];
  fixed?: Json;
  submit: string;
  success?: string;
  reveal?: RevealDef[];
  /** Ask "Are you sure?" with this text before sending (destructive actions). */
  confirm?: string;
  variant?: 'default' | 'outline' | 'destructive' | 'secondary';
  testId?: string;
  keepValues?: boolean;
  /** Where to go after success; `{id}` is replaced with the `id` in the response. */
  redirectTo?: string;
  /** Map a server error code to a friendlier sentence. */
  errors?: Record<string, string>;
  className?: string;
}

/**
 * One generic form for the admin screens: it builds the JSON body from its fields, calls the API and
 * shows the server's own reason when it refuses. It never decides anything: hiding or showing it is
 * cosmetic, the API is the authority.
 */
export function ApiForm(props: ApiFormProps) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [secrets, setSecrets] = useState<{ label: string; value: string }[] | null>(null);
  const fields = props.fields ?? [];
  const slug = (props.testId ?? props.submit).toLowerCase().replace(/[^a-z0-9]+/g, '-');

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (props.confirm && !asking) {
      setAsking(true);
      return;
    }
    const formElement = event.currentTarget;
    const body = build(fields, new FormData(formElement), props.fixed ?? {});
    setBusy(true);
    setError(null);
    setDone(null);
    const result = await send<Json>(props.method ?? 'POST', props.path, body);
    setBusy(false);
    setAsking(false);
    if (!result.ok) {
      setError(
        (result.code && props.errors?.[result.code]) ||
          describeError(t, result, t('consent.shared.theChangeWasNotMade')),
      );
      return;
    }
    if (!props.keepValues) formElement.reset();
    setDone(props.success ?? t('consent.shared.done'));
    if (props.reveal && result.data) {
      setSecrets(
        props.reveal.map((r) => ({ label: r.label, value: String(result.data?.[r.key] ?? '') })),
      );
    }
    if (props.redirectTo && result.data) {
      router.push(props.redirectTo.replace('{id}', String(result.data.id ?? '')));
      return;
    }
    router.refresh();
  }

  return (
    <form
      onSubmit={onSubmit}
      className={props.className ?? 'grid gap-3 sm:max-w-lg'}
      data-testid={props.testId ?? `form-${slug}`}
    >
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {done && !secrets ? <Alert variant="success">{done}</Alert> : null}
      {secrets ? <OneTimeValues values={secrets} onDismiss={() => setSecrets(null)} /> : null}
      {fields.map((f) => {
        const id = `${slug}-${f.name.replace(/\./g, '-')}`;
        return (
          <Field key={f.name} id={id} label={f.label} hint={f.hint}>
            {f.type === 'textarea' ? (
              <Textarea
                id={id}
                name={f.name}
                required={f.required}
                maxLength={f.maxLength}
                minLength={f.minLength}
                defaultValue={f.defaultValue as string | undefined}
                aria-describedby={f.hint ? `${id}-hint` : undefined}
              />
            ) : f.type === 'select' ? (
              <Select
                id={id}
                name={f.name}
                required={f.required}
                defaultValue={f.defaultValue as string | undefined}
                aria-describedby={f.hint ? `${id}-hint` : undefined}
              >
                {(f.options ?? []).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            ) : f.type === 'checkboxes' ? (
              <fieldset
                className="grid gap-1.5"
                aria-describedby={f.hint ? `${id}-hint` : undefined}
              >
                <legend className="sr-only">{f.label}</legend>
                {(f.options ?? []).map((o) => (
                  <label key={o.value} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      name={f.name}
                      value={o.value}
                      defaultChecked={(f.defaultValue as string[] | undefined)?.includes(o.value)}
                    />
                    {o.label}
                  </label>
                ))}
              </fieldset>
            ) : (
              <Input
                id={id}
                name={f.name}
                type={
                  f.type === 'number'
                    ? 'number'
                    : f.type === 'email'
                      ? 'email'
                      : f.type === 'datetime'
                        ? 'datetime-local'
                        : 'text'
                }
                required={f.required}
                maxLength={f.maxLength}
                minLength={f.minLength}
                defaultValue={f.defaultValue as string | undefined}
                aria-describedby={f.hint ? `${id}-hint` : undefined}
                autoComplete="off"
              />
            )}
          </Field>
        );
      })}
      <div className="flex flex-wrap items-center gap-2">
        {asking ? (
          <>
            <span className="text-sm" role="alert">
              {props.confirm}
            </span>
            <Button type="submit" variant="destructive" size="sm" disabled={busy}>
              {busy ? t('consent.shared.working') : t('consent.shared.yesContinue')}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setAsking(false)}>
              {t('consent.shared.cancel')}
            </Button>
          </>
        ) : (
          <Button type="submit" variant={props.variant ?? 'default'} disabled={busy}>
            {busy ? t('consent.shared.working') : props.submit}
          </Button>
        )}
      </div>
    </form>
  );
}

/** A single-click action (optionally with confirmation) that needs no input: approve, revoke, publish... */
export function ActionButton(props: Omit<ApiFormProps, 'fields' | 'className'>) {
  return <ApiForm {...props} className="grid gap-2" />;
}
