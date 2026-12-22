'use client';

import type { Schemas } from '@dpdp/shared-types';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  Select,
  Skeleton,
  Textarea,
} from '@dpdp/ui';
import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { formatDate, formatDateTime } from '@/lib/format';
import { clearSession, portal } from '@/lib/portal-client';
import { portalLabel } from '@/lib/portal-label';
import { useT } from '@/i18n/client';

/** Loads a list; a 401/403 means the session ended or was for another purpose. */
function useList<T>(slug: string, path: string) {
  const [data, setData] = useState<T | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'ended' | 'failed'>('loading');
  const load = useCallback(async () => {
    const res = await portal<T>('GET', slug, path);
    if (res.ok && res.data) {
      setData(res.data);
      setState('ok');
    } else if (res.status === 401 || res.status === 403) {
      clearSession(slug);
      setState('ended');
    } else {
      setState('failed');
    }
  }, [slug, path]);
  useEffect(() => {
    void load();
  }, [load]);
  return { data, state, reload: load };
}

function Gate({ state, slug, purpose }: { state: string; slug: string; purpose: string }) {
  const t = useT();
  if (state === 'loading')
    return (
      <div className="grid gap-2">
        <p role="status" className="text-sm text-muted-foreground">
          {t('portal.me.loading')}
        </p>
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  if (state === 'ended') {
    return (
      <p data-testid="session-ended">
        {t('portal.me.sessionEnded')}{' '}
        <Link className="text-primary underline" href={`/p/${slug}/verify?purpose=${purpose}`}>
          {t('portal.me.verifyLink')}
        </Link>
      </p>
    );
  }
  if (state === 'failed') return <Alert variant="destructive">{t('portal.me.failed')}</Alert>;
  return null;
}

/** "Are you sure?" in two steps, without a browser dialog. */
function Confirm({
  label,
  question,
  yes,
  onConfirm,
  busy,
}: {
  label: string;
  question: string;
  yes: string;
  onConfirm: () => void;
  busy: boolean;
}) {
  const t = useT();
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <Button variant="outline" size="sm" onClick={() => setAsking(true)}>
        {label}
      </Button>
    );
  }
  return (
    <div className="grid gap-2" role="group" aria-label={label}>
      <p className="text-sm" role="alert">
        {question}
      </p>
      <div className="flex gap-2">
        <Button
          variant="destructive"
          size="sm"
          disabled={busy}
          onClick={() => {
            onConfirm();
            setAsking(false);
          }}
        >
          {yes}
        </Button>
        <Button variant="outline" size="sm" onClick={() => setAsking(false)}>
          {t('portal.me.cancel')}
        </Button>
      </div>
    </div>
  );
}

const REQUEST_TYPES = ['ACCESS', 'CORRECTION', 'COMPLETION', 'UPDATING', 'ERASURE', 'NOMINATION'];
const GRIEVANCE_CATEGORIES = [
  'NOTICE',
  'CONSENT',
  'RIGHTS_REQUEST',
  'DATA_ACCURACY',
  'SECURITY',
  'OTHER',
];

// ---- Consents -----------------------------------------------------------------------------------

export function ConsentsPanel({ slug }: { slug: string }) {
  const t = useT();
  const { data, state, reload } = useList<Schemas['PortalConsentList']>(slug, 'me/consents');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function withdraw(purposeId: string, name: string) {
    setBusy(true);
    setError(null);
    setMessage(null);
    const res = await portal<Schemas['ConsentReceipt']>(
      'POST',
      slug,
      `me/consents/${purposeId}/withdraw`,
    );
    setBusy(false);
    if (!res.ok || !res.data) {
      setError(t('portal.me.errorGeneric'));
      return;
    }
    setMessage(t('portal.me.withdrawn', { name, receipt: res.data.receipt_id }));
    await reload();
  }

  if (!data) return <Gate state={state} slug={slug} purpose="manage_consent" />;
  return (
    <div className="grid gap-3">
      {message ? (
        <Alert variant="success" data-testid="withdraw-receipt">
          {message}
        </Alert>
      ) : null}
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {data.data.length === 0 ? <p>{t('portal.me.consentsEmpty')}</p> : null}
      <ul className="grid gap-3" data-testid="consent-list">
        {data.data.map((c) => (
          <li key={c.purpose_id}>
            <Card>
              <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-6">
                <div>
                  <p className="font-medium">{c.purpose_name}</p>
                  <p className="text-xs text-muted-foreground">
                    {t('portal.me.consentWhen', { date: formatDate(c.decided_at) })}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <Badge variant={c.decision === 'GRANTED' ? 'success' : 'secondary'}>
                    {portalLabel(t, 'portal.me.consentDecision', c.decision)}
                  </Badge>
                  {c.decision === 'GRANTED' ? (
                    <Confirm
                      label={`${t('portal.me.withdraw')}: ${c.purpose_name}`}
                      question={t('portal.me.withdrawConfirm', { name: c.purpose_name })}
                      yes={t('portal.me.withdrawYes')}
                      busy={busy}
                      onConfirm={() => void withdraw(c.purpose_id, c.purpose_name)}
                    />
                  ) : null}
                </div>
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---- Requests and nominations ---------------------------------------------------------------------

export function RequestsPanel({ slug }: { slug: string }) {
  const t = useT();
  const list = useList<Schemas['PortalPrivacyRequestList']>(slug, 'me/requests');
  const nominations = useList<Schemas['PortalNominationList']>(slug, 'me/nominations');
  const [type, setType] = useState('ACCESS');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Schemas['PortalPrivacyRequestDetail'] | null>(null);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const text = (name: string) => String(form.get(name) ?? '').trim();
    const body: Record<string, unknown> = { type };
    if (text('details')) body.details = text('details');
    if (type === 'NOMINATION') {
      body.nominee = {
        name: text('nominee_name'),
        contact: text('nominee_contact'),
        ...(text('nominee_relationship') ? { relationship: text('nominee_relationship') } : {}),
      };
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    const res = await portal<Schemas['PortalPrivacyRequest']>('POST', slug, 'me/requests', body);
    setBusy(false);
    if (!res.ok || !res.data) {
      setError(
        res.code === 'active_nomination_exists'
          ? (res.message ?? t('portal.me.errorGeneric'))
          : t('portal.me.errorGeneric'),
      );
      return;
    }
    formElement.reset();
    setMessage(t('portal.me.requestSent', { reference: res.data.reference }));
    await Promise.all([list.reload(), nominations.reload()]);
  }

  async function view(id: string) {
    if (open?.id === id) {
      setOpen(null);
      return;
    }
    const res = await portal<Schemas['PortalPrivacyRequestDetail']>(
      'GET',
      slug,
      `me/requests/${id}`,
    );
    if (res.ok && res.data) setOpen(res.data);
  }

  async function revoke(id: string) {
    setBusy(true);
    const res = await portal('POST', slug, `me/nominations/${id}/revoke`);
    setBusy(false);
    if (res.ok) {
      setMessage(t('portal.me.revoked'));
      await nominations.reload();
    } else setError(t('portal.me.errorGeneric'));
  }

  if (!list.data) return <Gate state={list.state} slug={slug} purpose="privacy_request" />;
  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{t('portal.me.requestsTitle')}</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={create} className="grid gap-3 sm:max-w-lg" data-testid="request-form">
            {message ? (
              <Alert variant="success" data-testid="request-sent">
                {message}
              </Alert>
            ) : null}
            {error ? <Alert variant="destructive">{error}</Alert> : null}
            <Field id="rtype" label={t('portal.me.requestType')}>
              <Select id="rtype" value={type} onChange={(e) => setType(e.target.value)}>
                {REQUEST_TYPES.map((v) => (
                  <option key={v} value={v}>
                    {portalLabel(t, 'portal.me.requestTypes', v)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              id="rdetails"
              label={t('portal.me.requestDetails')}
              hint={t('portal.me.requestDetailsHint')}
            >
              <Textarea
                id="rdetails"
                name="details"
                maxLength={5000}
                aria-describedby="rdetails-hint"
              />
            </Field>
            {type === 'NOMINATION' ? (
              <>
                <Field id="nname" label={t('portal.me.nomineeName')}>
                  <Input id="nname" name="nominee_name" required maxLength={200} />
                </Field>
                <Field id="ncontact" label={t('portal.me.nomineeContact')}>
                  <Input id="ncontact" name="nominee_contact" required maxLength={254} />
                </Field>
                <Field id="nrel" label={t('portal.me.nomineeRelationship')}>
                  <Input id="nrel" name="nominee_relationship" maxLength={100} />
                </Field>
              </>
            ) : null}
            <div>
              <Button type="submit" disabled={busy}>
                {busy ? t('portal.me.sending') : t('portal.me.submitRequest')}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <section aria-labelledby="my-requests" className="grid gap-3">
        <h2 id="my-requests" className="text-lg font-semibold">
          {t('portal.me.requestsList')}
        </h2>
        {list.data.data.length === 0 ? <p>{t('portal.me.requestsEmpty')}</p> : null}
        <ul className="grid gap-3" data-testid="request-list">
          {list.data.data.map((r) => (
            <li key={r.id}>
              <Card>
                <CardContent className="grid gap-2 pt-6">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-medium">
                        {r.reference} · {portalLabel(t, 'portal.me.requestTypes', r.type)}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {t('portal.me.received', { date: formatDate(r.received_at) })} ·{' '}
                        {r.sla_configured && r.due_at
                          ? t('portal.me.due', { date: formatDate(r.due_at) })
                          : t('portal.me.noDeadline')}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant="secondary" data-testid={`status-${r.reference}`}>
                        {portalLabel(t, 'portal.me.statuses', r.status)}
                      </Badge>
                      <Button
                        size="sm"
                        variant="outline"
                        aria-expanded={open?.id === r.id}
                        onClick={() => void view(r.id)}
                      >
                        {open?.id === r.id ? t('portal.me.hide') : t('portal.me.view')}{' '}
                        {r.reference}
                      </Button>
                    </div>
                  </div>
                  {open?.id === r.id ? (
                    <div className="grid gap-2 border-t pt-2" data-testid="request-detail">
                      <h3 className="text-sm font-medium">{t('portal.me.responses')}</h3>
                      {open.communications.length === 0 ? (
                        <p className="text-sm">{t('portal.me.noResponses')}</p>
                      ) : (
                        open.communications.map((c) => (
                          <div key={c.id} className="rounded-md bg-muted p-2 text-sm">
                            <p className="text-xs text-muted-foreground">
                              {formatDateTime(c.occurred_at)}
                            </p>
                            <p className="whitespace-pre-line" data-testid="staff-response">
                              {c.body}
                            </p>
                          </div>
                        ))
                      )}
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="my-nominee" className="grid gap-3">
        <h2 id="my-nominee" className="text-lg font-semibold">
          {t('portal.me.nominationsTitle')}
        </h2>
        {nominations.data && nominations.data.data.length === 0 ? (
          <p>{t('portal.me.nominationsEmpty')}</p>
        ) : null}
        <ul className="grid gap-2" data-testid="nomination-list">
          {(nominations.data?.data ?? []).map((n) => (
            <li
              key={n.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm"
            >
              <span>
                {t('portal.me.nomineeLine', { name: n.nominee_name, contact: n.nominee_contact })}{' '}
                <Badge variant="secondary">
                  {portalLabel(t, 'portal.me.nominationStatus', n.status)}
                </Badge>
              </span>
              {n.status === 'ACTIVE' ? (
                <Confirm
                  label={`${t('portal.me.revoke')}: ${n.nominee_name}`}
                  question={t('portal.me.revokeConfirm')}
                  yes={t('portal.me.revokeYes')}
                  busy={busy}
                  onConfirm={() => void revoke(n.id)}
                />
              ) : null}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

// ---- Grievances -------------------------------------------------------------------------------------

export function GrievancesPanel({ slug }: { slug: string }) {
  const t = useT();
  const list = useList<Schemas['PortalGrievanceList']>(slug, 'me/grievances');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    setBusy(true);
    setError(null);
    setMessage(null);
    const res = await portal<Schemas['PortalGrievance']>('POST', slug, 'me/grievances', {
      category: String(form.get('category')),
      description: String(form.get('description') ?? '').trim(),
    });
    setBusy(false);
    if (!res.ok || !res.data) {
      setError(t('portal.me.errorGeneric'));
      return;
    }
    formElement.reset();
    setMessage(
      t('portal.me.grievanceSent', {
        reference: res.data.reference,
        due: formatDate(res.data.due_at),
      }),
    );
    await list.reload();
  }

  if (!list.data) return <Gate state={list.state} slug={slug} purpose="grievance" />;
  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{t('portal.me.grievancesTitle')}</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={create} className="grid gap-3 sm:max-w-lg" data-testid="grievance-form">
            {message ? (
              <Alert variant="success" data-testid="grievance-sent">
                {message}
              </Alert>
            ) : null}
            {error ? <Alert variant="destructive">{error}</Alert> : null}
            <Field id="gcat" label={t('portal.me.grievanceCategory')}>
              <Select id="gcat" name="category" defaultValue="OTHER">
                {GRIEVANCE_CATEGORIES.map((v) => (
                  <option key={v} value={v}>
                    {portalLabel(t, 'portal.me.grievanceCategories', v)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field id="gdesc" label={t('portal.me.grievanceDescription')}>
              <Textarea id="gdesc" name="description" required maxLength={5000} />
            </Field>
            <div>
              <Button type="submit" disabled={busy}>
                {busy ? t('portal.me.sending') : t('portal.me.submitGrievance')}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
      <section aria-labelledby="my-grievances" className="grid gap-3">
        <h2 id="my-grievances" className="text-lg font-semibold">
          {t('portal.me.grievancesList')}
        </h2>
        {list.data.data.length === 0 ? <p>{t('portal.me.grievancesEmpty')}</p> : null}
        <GrievanceList slug={slug} items={list.data.data} />
      </section>
    </div>
  );
}

function GrievanceList({ slug, items }: { slug: string; items: Schemas['PortalGrievance'][] }) {
  const t = useT();
  const [open, setOpen] = useState<Schemas['PortalGrievanceDetail'] | null>(null);
  async function view(id: string) {
    if (open?.id === id) return setOpen(null);
    const res = await portal<Schemas['PortalGrievanceDetail']>('GET', slug, `me/grievances/${id}`);
    if (res.ok && res.data) setOpen(res.data);
  }
  return (
    <ul className="grid gap-3" data-testid="grievance-list">
      {items.map((g) => (
        <li key={g.id}>
          <Card>
            <CardContent className="grid gap-2 pt-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-medium">
                    {g.reference} ·{' '}
                    {portalLabel(t, 'portal.me.grievanceCategories', g.category ?? 'OTHER')}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t('portal.me.received', { date: formatDate(g.received_at) })} ·{' '}
                    {t('portal.me.grievanceDue', { date: formatDate(g.due_at) })}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant="secondary">
                    {portalLabel(t, 'portal.me.statuses', g.status)}
                  </Badge>
                  <Button
                    size="sm"
                    variant="outline"
                    aria-expanded={open?.id === g.id}
                    onClick={() => void view(g.id)}
                  >
                    {open?.id === g.id ? t('portal.me.hide') : t('portal.me.view')} {g.reference}
                  </Button>
                </div>
              </div>
              {open?.id === g.id ? (
                <div className="grid gap-2 border-t pt-2">
                  <h3 className="text-sm font-medium">{t('portal.me.responses')}</h3>
                  {open.communications.length === 0 ? (
                    <p className="text-sm">{t('portal.me.noResponses')}</p>
                  ) : (
                    open.communications.map((c) => (
                      <div key={c.id} className="rounded-md bg-muted p-2 text-sm">
                        <p className="text-xs text-muted-foreground">
                          {formatDateTime(c.occurred_at)}
                        </p>
                        <p className="whitespace-pre-line">{c.body}</p>
                      </div>
                    ))
                  )}
                </div>
              ) : null}
            </CardContent>
          </Card>
        </li>
      ))}
    </ul>
  );
}
