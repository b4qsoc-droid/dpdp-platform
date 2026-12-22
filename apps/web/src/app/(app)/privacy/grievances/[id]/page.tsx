import type { Schemas } from '@dpdp/shared-types';
import { Badge, Card, CardContent, CardHeader, CardTitle } from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { CaseActions, CaseCommunications, CaseTimeline } from '@/components/consent/case-view';
import { LoadError, PageHeader } from '@/components/consent/page-bits';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { humanize, statusVariant } from '@/lib/labels';
import { memberOptions } from '@/lib/people';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('privacy.grievances.grievance') };
}

export default async function GrievancePage({ params }: { params: Promise<{ id: string }> }) {
  const t = await getT();
  const NOT_SHOWN = t('privacy.grievances.notRecordedOrNotShown');
  const { id } = await params;
  const { membership } = await requireWorkspace();
  const res = await api<Schemas['GrievanceDetail']>(
    'GET',
    `/api/v1/grievances/${encodeURIComponent(id)}`,
  );
  if (res.status === 404) notFound();
  if (!res.data) {
    return (
      <div className="grid gap-4">
        <PageHeader title={t('privacy.grievances.grievance')} />
        <LoadError result={res} what={t('consent.what.grievance')} />
      </div>
    );
  }
  const g = res.data;
  const members = await memberOptions();
  const assignee = members.find((m) => m.value === g.assignee_user_id)?.label;
  const mayUpdate = roleMay(membership.role, 'update', 'grievances');

  return (
    <div className="grid gap-6">
      <PageHeader title={g.reference}>
        <Link href="/privacy/grievances" className="text-sm text-primary underline">
          {t('privacy.grievances.backToGrievances')}
        </Link>
      </PageHeader>
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            {humanize(g.category)}
            <Badge variant={statusVariant(g.status)} data-testid="grievance-status">
              {humanize(g.status)}
            </Badge>
            {g.is_escalated ? (
              <Badge variant="warning">{t('privacy.grievances.escalated')}</Badge>
            ) : null}
            {g.is_overdue ? (
              <Badge variant="destructive">{t('privacy.grievances.overdue')}</Badge>
            ) : null}
          </CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2 text-sm sm:grid-cols-2">
          <p>
            {t('privacy.grievances.receivedReceivedAt', {
              received_at: formatDateTime(g.received_at),
            })}
          </p>
          <p>{t('privacy.grievances.dueDueAt', { due_at: formatDateTime(g.due_at) })}</p>
          <p>
            {t('privacy.grievances.assignedToV', {
              v:
                assignee ?? (g.assignee_user_id ? t('common.aTeamMember') : t('common.unassigned')),
            })}
          </p>
          <p>{t('privacy.grievances.complainantV', { v: g.complainant_email ?? NOT_SHOWN })}</p>
          <div className="sm:col-span-2">
            <p className="font-medium">{t('privacy.grievances.description')}</p>
            <p className="whitespace-pre-line" data-testid="grievance-description">
              {g.description ?? NOT_SHOWN}
            </p>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t('privacy.grievances.actions')}</CardTitle>
        </CardHeader>
        <CardContent>
          {mayUpdate ? (
            <CaseActions
              kind="grievances"
              id={g.id}
              status={g.status}
              isEscalated={g.is_escalated}
              role={membership.role}
              members={members}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              {t('privacy.grievances.yourRoleCanReadThis')}
            </p>
          )}
        </CardContent>
      </Card>
      <CaseCommunications items={g.communications} />
      <CaseTimeline events={g.events} />
    </div>
  );
}
