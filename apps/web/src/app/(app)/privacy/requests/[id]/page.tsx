import type { Schemas } from '@dpdp/shared-types';
import { Badge, Card, CardContent, CardHeader, CardTitle } from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { CaseActions, CaseCommunications, CaseTimeline } from '@/components/consent/case-view';
import { LoadError, PageHeader } from '@/components/consent/page-bits';
import { api } from '@/lib/api';
import { formatDate, formatDateTime } from '@/lib/format';
import { humanize, statusVariant } from '@/lib/labels';
import { memberOptions } from '@/lib/people';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';

export const metadata: Metadata = { title: 'Rights request' };

const NOT_SHOWN = 'Not recorded, or not shown to your role.';

export default async function RequestPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { membership } = await requireWorkspace();
  const res = await api<Schemas['PrivacyRequestDetail']>(
    'GET',
    `/api/v1/privacy-requests/${encodeURIComponent(id)}`,
  );
  if (res.status === 404) notFound();
  if (!res.data) {
    return (
      <div className="grid gap-4">
        <PageHeader title="Rights request" />
        <LoadError result={res} what="This request" />
      </div>
    );
  }
  const r = res.data;
  const members = await memberOptions();
  const assignee = members.find((m) => m.value === r.assignee_user_id)?.label;
  const mayUpdate = roleMay(membership.role, 'update', 'privacy_requests');

  return (
    <div className="grid gap-6">
      <PageHeader title={r.reference}>
        <Link href="/privacy/requests" className="text-sm text-primary underline">
          Back to requests
        </Link>
      </PageHeader>
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            {humanize(r.type)}
            <Badge variant={statusVariant(r.status)} data-testid="request-status">
              {humanize(r.status)}
            </Badge>
            {r.is_escalated ? <Badge variant="warning">Escalated</Badge> : null}
            {r.is_overdue ? <Badge variant="destructive">Overdue</Badge> : null}
          </CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2 text-sm sm:grid-cols-2">
          <p>Channel: {humanize(r.channel)}</p>
          <p>Received: {formatDateTime(r.received_at)}</p>
          <p>Due: {r.sla_configured ? formatDate(r.due_at) : 'No response period is configured'}</p>
          <p>Assigned to: {assignee ?? (r.assignee_user_id ? 'A member' : 'Unassigned')}</p>
          <p>Requester: {r.requester.name ?? NOT_SHOWN}</p>
          <p>Email: {r.requester.email ?? NOT_SHOWN}</p>
          <p>Phone: {r.requester.phone ?? '–'}</p>
          <p>Reopened {r.reopen_count} time(s)</p>
          <div className="sm:col-span-2">
            <p className="font-medium">What they asked</p>
            <p className="whitespace-pre-line" data-testid="request-details">
              {r.details ?? NOT_SHOWN}
            </p>
          </div>
          {r.refusal_reason ? (
            <div className="sm:col-span-2">
              <p className="font-medium">Reason for refusing</p>
              <p className="whitespace-pre-line">{r.refusal_reason}</p>
            </div>
          ) : null}
          {r.identity_verifications.length > 0 ? (
            <div className="sm:col-span-2">
              <p className="font-medium">Identity checks</p>
              <ul className="list-disc pl-5">
                {r.identity_verifications.map((v) => (
                  <li key={v.id}>
                    {humanize(v.method)} · {humanize(v.status)} · {formatDateTime(v.verified_at)}
                    {v.notes ? ` · ${v.notes}` : ''}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Actions</CardTitle>
        </CardHeader>
        <CardContent>
          {mayUpdate ? (
            <CaseActions
              kind="privacy-requests"
              id={r.id}
              status={r.status}
              isEscalated={r.is_escalated}
              role={membership.role}
              members={members}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              Your role can read this request but not act on it.
            </p>
          )}
          <p className="mt-3 text-xs text-muted-foreground">
            Erasure is carried out by the erasure workflow after approval; approving here records
            the decision and notifies it, it does not delete data by itself.
          </p>
        </CardContent>
      </Card>
      <CaseCommunications items={r.communications} />
      <CaseTimeline events={r.events} />
    </div>
  );
}
