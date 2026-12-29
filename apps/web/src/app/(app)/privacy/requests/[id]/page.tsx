import type { Schemas } from '@dpdp/shared-types';
import { Badge, Card, CardContent, CardHeader, CardTitle } from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { CaseActions, CaseCommunications, CaseTimeline } from '@/components/consent/case-view';
import { LoadError, PageHeader } from '@/components/consent/page-bits';
import { api } from '@/lib/api';
import { channelLabel, formatDate, formatDateTime } from '@/lib/format';
import { humanize, statusVariant } from '@/lib/labels';
import { memberOptions } from '@/lib/people';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('privacy.requests.rightsRequest') };
}

export default async function RequestPage({ params }: { params: Promise<{ id: string }> }) {
  const t = await getT();
  const NOT_SHOWN = t('privacy.requests.notRecordedOrNotShown');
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
        <PageHeader title={t('privacy.requests.rightsRequest')} />
        <LoadError result={res} what={t('consent.what.request')} />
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
          {t('privacy.requests.backToRequests')}
        </Link>
      </PageHeader>
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            {humanize(r.type)}
            <Badge variant={statusVariant(r.status)} data-testid="request-status">
              {humanize(r.status)}
            </Badge>
            {r.is_escalated ? (
              <Badge variant="warning">{t('privacy.requests.escalated')}</Badge>
            ) : null}
            {r.is_overdue ? (
              <Badge variant="destructive">{t('privacy.requests.overdue')}</Badge>
            ) : null}
          </CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2 text-sm sm:grid-cols-2">
          <p>{t('privacy.requests.channelChannel', { channel: channelLabel(t, r.channel) })}</p>
          <p>
            {t('privacy.requests.receivedReceivedAt', {
              received_at: formatDateTime(r.received_at),
            })}
          </p>
          <p>
            {t('privacy.requests.dueV', {
              v: r.sla_configured ? formatDate(r.due_at) : t('privacy.requests.noResponsePeriod'),
            })}
          </p>
          <p>
            {t('privacy.requests.assignedToV', {
              v:
                assignee ?? (r.assignee_user_id ? t('common.aTeamMember') : t('common.unassigned')),
            })}
          </p>
          <p>{t('privacy.requests.requesterV', { v: r.requester.name ?? NOT_SHOWN })}</p>
          <p>{t('privacy.requests.emailV', { v: r.requester.email ?? NOT_SHOWN })}</p>
          <p>{t('privacy.requests.phoneV', { v: r.requester.phone ?? '–' })}</p>
          <p>{t('privacy.requests.reopenedReopenCountTimeS', { reopen_count: r.reopen_count })}</p>
          <div className="sm:col-span-2">
            <p className="font-medium">{t('privacy.requests.whatTheyAsked')}</p>
            <p className="whitespace-pre-line" data-testid="request-details">
              {r.details ?? NOT_SHOWN}
            </p>
          </div>
          {r.refusal_reason ? (
            <div className="sm:col-span-2">
              <p className="font-medium">{t('privacy.requests.reasonForRefusing')}</p>
              <p className="whitespace-pre-line">{r.refusal_reason}</p>
            </div>
          ) : null}
          {r.identity_verifications.length > 0 ? (
            <div className="sm:col-span-2">
              <p className="font-medium">{t('privacy.requests.identityChecks')}</p>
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
          <CardTitle>{t('privacy.requests.actions')}</CardTitle>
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
              {t('privacy.requests.yourRoleCanReadThis')}
            </p>
          )}
          <p className="mt-3 text-xs text-muted-foreground">
            {t('privacy.requests.erasureIsCarriedOutBy')}
          </p>
        </CardContent>
      </Card>
      <CaseCommunications items={r.communications} />
      <CaseTimeline events={r.events} />
    </div>
  );
}
