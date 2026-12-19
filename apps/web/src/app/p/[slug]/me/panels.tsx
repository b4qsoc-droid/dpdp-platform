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
  Textarea,
} from '@dpdp/ui';
import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { formatDate, formatDateTime } from '@/lib/format';
import { clearSession, portal } from '@/lib/portal-client';
import { S } from '@/lib/portal-strings';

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
  if (state === 'loading') return <p role="status">{S.me.loading}</p>;
  if (state === 'ended') {
    return (
      <p data-testid="session-ended">
        {S.me.sessionEnded}{' '}
        <Link className="text-primary underline" href={`/p/${slug}/verify?purpose=${purpose}`}>
          {S.me.verifyLink}
        </Link>
      </p>
    );
  }
  if (state === 'failed') return <Alert variant="destructive">{S.me.failed}</Alert>;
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
          {S.me.cancel}
        </Button>
      </div>
    </div>
  );
}

const statusLabel = (s: string) => S.me.statuses[s] ?? s;

// ---- Consents -----------------------------------------------------------------------------------

export function ConsentsPanel({ slug }: { slug: string }) {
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
      setError(S.me.errorGeneric);
      return;
    }
    setMessage(S.me.withdrawn(name, res.data.receipt_id));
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
      {data.data.length === 0 ? <p>{S.me.consentsEmpty}</p> : null}
      <ul className="grid gap-3" data-testid="consent-list">
        {data.data.map((c) => (
          <li key={c.purpose_id}>
            <Card>
              <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-6">
                <div>
                  <p className="font-medium">{c.purpose_name}</p>
                  <p className="text-xs text-muted-foreground">
                    {S.me.consentWhen(formatDate(c.decided_at))}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <Badge variant={c.decision === 'GRANTED' ? 'success' : 'secondary'}>
                    {S.me.consentDecision[c.decision] ?? c.decision}
                  </Badge>
                  {c.decision === 'GRANTED' ? (
                    <Confirm
                      label={`${S.me.withdraw}: ${c.purpose_name}`}
                      question={S.me.withdrawConfirm(c.purpose_name)}
                      yes={S.me.withdrawYes}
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
          ? (res.message ?? S.me.errorGeneric)
          : S.me.errorGeneric,
      );
      return;
    }
    formElement.reset();
    setMessage(S.me.requestSent(res.data.reference));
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
      setMessage(S.me.revoked);
      await nominations.reload();
    } else setError(S.me.errorGeneric);
  }

  if (!list.data) return <Gate state={list.state} slug={slug} purpose="privacy_request" />;
  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{S.me.requestsTitle}</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={create} className="grid gap-3 sm:max-w-lg" data-testid="request-form">
            {message ? (
              <Alert variant="success" data-testid="request-sent">
                {message}
              </Alert>
            ) : null}
            {error ? <Alert variant="destructive">{error}</Alert> : null}
            <Field id="rtype" label={S.me.requestType}>
              <Select id="rtype" value={type} onChange={(e) => setType(e.target.value)}>
                {Object.entries(S.me.requestTypes).map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field id="rdetails" label={S.me.requestDetails} hint={S.me.requestDetailsHint}>
              <Textarea
                id="rdetails"
                name="details"
                maxLength={5000}
                aria-describedby="rdetails-hint"
              />
            </Field>
            {type === 'NOMINATION' ? (
              <>
                <Field id="nname" label={S.me.nomineeName}>
                  <Input id="nname" name="nominee_name" required maxLength={200} />
                </Field>
                <Field id="ncontact" label={S.me.nomineeContact}>
                  <Input id="ncontact" name="nominee_contact" required maxLength={254} />
                </Field>
                <Field id="nrel" label={S.me.nomineeRelationship}>
                  <Input id="nrel" name="nominee_relationship" maxLength={100} />
                </Field>
              </>
            ) : null}
            <div>
              <Button type="submit" disabled={busy}>
                {busy ? S.me.sending : S.me.submitRequest}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <section aria-labelledby="my-requests" className="grid gap-3">
        <h2 id="my-requests" className="text-lg font-semibold">
          {S.me.requestsList}
        </h2>
        {list.data.data.length === 0 ? <p>{S.me.requestsEmpty}</p> : null}
        <ul className="grid gap-3" data-testid="request-list">
          {list.data.data.map((r) => (
            <li key={r.id}>
              <Card>
                <CardContent className="grid gap-2 pt-6">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-medium">
                        {r.reference} · {S.me.requestTypes[r.type] ?? r.type}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {S.me.received(formatDate(r.received_at))} ·{' '}
                        {r.sla_configured && r.due_at
                          ? S.me.due(formatDate(r.due_at))
                          : S.me.noDeadline}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant="secondary" data-testid={`status-${r.reference}`}>
                        {statusLabel(r.status)}
                      </Badge>
                      <Button
                        size="sm"
                        variant="outline"
                        aria-expanded={open?.id === r.id}
                        onClick={() => void view(r.id)}
                      >
                        {open?.id === r.id ? S.me.hide : S.me.view} {r.reference}
                      </Button>
                    </div>
                  </div>
                  {open?.id === r.id ? (
                    <div className="grid gap-2 border-t pt-2" data-testid="request-detail">
                      <h3 className="text-sm font-medium">{S.me.responses}</h3>
                      {open.communications.length === 0 ? (
                        <p className="text-sm">{S.me.noResponses}</p>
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
          {S.me.nominationsTitle}
        </h2>
        {nominations.data && nominations.data.data.length === 0 ? (
          <p>{S.me.nominationsEmpty}</p>
        ) : null}
        <ul className="grid gap-2" data-testid="nomination-list">
          {(nominations.data?.data ?? []).map((n) => (
            <li
              key={n.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm"
            >
              <span>
                {S.me.nomineeLine(n.nominee_name, n.nominee_contact)}{' '}
                <Badge variant="secondary">{S.me.nominationStatus[n.status] ?? n.status}</Badge>
              </span>
              {n.status === 'ACTIVE' ? (
                <Confirm
                  label={`${S.me.revoke}: ${n.nominee_name}`}
                  question={S.me.revokeConfirm}
                  yes={S.me.revokeYes}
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
      setError(S.me.errorGeneric);
      return;
    }
    formElement.reset();
    setMessage(S.me.grievanceSent(res.data.reference, formatDate(res.data.due_at)));
    await list.reload();
  }

  if (!list.data) return <Gate state={list.state} slug={slug} purpose="grievance" />;
  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{S.me.grievancesTitle}</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={create} className="grid gap-3 sm:max-w-lg" data-testid="grievance-form">
            {message ? (
              <Alert variant="success" data-testid="grievance-sent">
                {message}
              </Alert>
            ) : null}
            {error ? <Alert variant="destructive">{error}</Alert> : null}
            <Field id="gcat" label={S.me.grievanceCategory}>
              <Select id="gcat" name="category" defaultValue="OTHER">
                {Object.entries(S.me.grievanceCategories).map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field id="gdesc" label={S.me.grievanceDescription}>
              <Textarea id="gdesc" name="description" required maxLength={5000} />
            </Field>
            <div>
              <Button type="submit" disabled={busy}>
                {busy ? S.me.sending : S.me.submitGrievance}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
      <section aria-labelledby="my-grievances" className="grid gap-3">
        <h2 id="my-grievances" className="text-lg font-semibold">
          {S.me.grievancesList}
        </h2>
        {list.data.data.length === 0 ? <p>{S.me.grievancesEmpty}</p> : null}
        <GrievanceList slug={slug} items={list.data.data} />
      </section>
    </div>
  );
}

function GrievanceList({ slug, items }: { slug: string; items: Schemas['PortalGrievance'][] }) {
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
                    {g.reference} · {S.me.grievanceCategories[g.category ?? 'OTHER'] ?? g.category}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {S.me.received(formatDate(g.received_at))} ·{' '}
                    {S.me.grievanceDue(formatDate(g.due_at))}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant="secondary">{statusLabel(g.status)}</Badge>
                  <Button
                    size="sm"
                    variant="outline"
                    aria-expanded={open?.id === g.id}
                    onClick={() => void view(g.id)}
                  >
                    {open?.id === g.id ? S.me.hide : S.me.view} {g.reference}
                  </Button>
                </div>
              </div>
              {open?.id === g.id ? (
                <div className="grid gap-2 border-t pt-2">
                  <h3 className="text-sm font-medium">{S.me.responses}</h3>
                  {open.communications.length === 0 ? (
                    <p className="text-sm">{S.me.noResponses}</p>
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
