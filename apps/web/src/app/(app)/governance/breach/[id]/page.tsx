import type { Schemas } from '@dpdp/shared-types';
import {
  Alert,
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
} from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AccessDenied } from '@/components/access-denied';
import { getT } from '@/i18n/server';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import {
  INCIDENT_NEXT,
  INCIDENT_STATUS_LABEL_KEY,
  SEVERITY_LABEL_KEY,
  labelOf,
  memberLabels,
} from '@/lib/governance';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { ActionsLog } from './actions-log';
import { CertInForm } from './cert-in-form';
import { DeadlineClock } from './clock';
import { ExtensionForm } from './extension-form';
import { NotificationsPanel } from './notifications-panel';
import { TransitionPanel } from './transition-panel';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('governance.meta.incident') };
}

export default async function IncidentPage({ params }: { params: Promise<{ id: string }> }) {
  const { membership } = await requireWorkspace();
  const t = await getT();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [incident, notices, actions, names] = await Promise.all([
    api<Schemas['Incident']>('GET', `/api/v1/incidents/${id}`),
    api<Schemas['IncidentNotificationList']>('GET', `/api/v1/incidents/${id}/notifications`),
    api<Schemas['IncidentActionList']>('GET', `/api/v1/incidents/${id}/actions`),
    memberLabels(),
  ]);
  if (incident.status === 404) notFound();
  if (!incident.data) return <AccessDenied what={t('governance.breach.theIncident')} />;
  const i = incident.data;
  const mayUpdate = roleMay(membership.role, 'update', 'incidents');
  const mayApprove = roleMay(membership.role, 'approve', 'incidents');
  const closed = i.status === 'CLOSED';
  const ruledOut = i.status === 'NOT_A_BREACH';
  const moves = (INCIDENT_NEXT[i.status] ?? []).filter((m) =>
    ['CONFIRMED_BREACH', 'NOT_A_BREACH', 'CLOSED'].includes(m.to) ? mayApprove : mayUpdate,
  );
  const extended = i.board_extension_until !== null;

  return (
    <div className="grid gap-6">
      <div>
        <p className="text-sm">
          <Link href="/governance/breach" className="underline">
            {t('governance.breach.allIncidents')}
          </Link>
        </p>
        <h1 className="mt-1 flex flex-wrap items-center gap-2 text-2xl font-semibold">
          {i.title}
          <Badge variant={closed ? 'secondary' : 'warning'}>
            {labelOf(t, INCIDENT_STATUS_LABEL_KEY, i.status)}
          </Badge>
        </h1>
        <p className="text-sm text-muted-foreground">
          {t('governance.breach.referenceSeverity', {
            reference: i.reference,
            severity: labelOf(t, SEVERITY_LABEL_KEY, i.severity),
          })}
        </p>
      </div>

      <Card data-testid="clock-card">
        <CardHeader>
          <CardTitle>{t('governance.breach.clock.title')}</CardTitle>
          <CardDescription>{t('governance.breach.clock.help')}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-2 text-sm">
          <p className="text-xl font-semibold">
            <DeadlineClock dueAt={i.effective_report_due_at} stopped={closed || ruledOut} />
          </p>
          <p>
            {t.rich(
              'governance.breach.clock.line',
              { due: (chunks) => <strong data-testid="due-at">{chunks}</strong> },
              {
                aware: formatDateTime(i.aware_at),
                due: formatDateTime(i.effective_report_due_at),
                original: extended
                  ? t('governance.breach.clock.original', {
                      at: formatDateTime(i.detailed_report_due_at),
                    })
                  : '',
              },
            )}
          </p>
          {extended ? (
            <p data-testid="extension-note">
              {t('governance.breach.clock.extension', {
                until: formatDateTime(i.board_extension_until),
                reference: i.board_extension_reference ?? '',
              })}
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('governance.breach.nextStep')}</CardTitle>
        </CardHeader>
        <CardContent>
          {mayUpdate ? (
            <TransitionPanel incidentId={i.id} moves={moves} />
          ) : (
            <p className="text-sm text-muted-foreground">{t('governance.breach.readOnly')}</p>
          )}
          {i.status === 'NOTIFYING' ? (
            <p className="mt-3 text-sm text-muted-foreground">
              {t('governance.breach.closingNeeds')}
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('governance.breach.certin.title')}</CardTitle>
          <CardDescription>{t('governance.breach.certin.help')}</CardDescription>
        </CardHeader>
        <CardContent>
          {mayUpdate && !closed ? (
            <CertInForm
              incidentId={i.id}
              current={i.cert_in_applicable}
              notes={i.cert_in_assessment_notes}
            />
          ) : (
            <p className="text-sm" data-testid="certin-state">
              {i.cert_in_applicable === null
                ? t('governance.breach.certin.notAssessed')
                : i.cert_in_applicable
                  ? t('governance.breach.certin.applies')
                  : t('governance.breach.certin.notApplies')}
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('governance.breach.tasks')}</CardTitle>
        </CardHeader>
        <CardContent>
          {i.tasks.length === 0 ? (
            <EmptyState title={t('governance.breach.noTasks')} />
          ) : (
            <ul className="grid gap-1 text-sm" data-testid="incident-tasks">
              {i.tasks.map((task) => {
                const status = t.has(`governance.breach.taskStatus.${task.status}`)
                  ? t(`governance.breach.taskStatus.${task.status}`)
                  : task.status.toLowerCase().replace('_', ' ');
                return (
                  <li key={task.id}>
                    {task.due_at
                      ? t('governance.breach.taskLineDue', {
                          title: task.title,
                          status,
                          due: formatDateTime(task.due_at),
                        })
                      : t('governance.breach.taskLine', { title: task.title, status })}
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('governance.breach.notices.title')}</CardTitle>
          <CardDescription>{t('governance.breach.notices.help')}</CardDescription>
        </CardHeader>
        <CardContent>
          {notices.data ? (
            <NotificationsPanel
              incidentId={i.id}
              notifications={notices.data.data}
              mayWrite={mayUpdate}
              mayApprove={mayApprove}
              closed={closed}
            />
          ) : (
            <Alert variant="info">{t('governance.breach.notices.cannotSee')}</Alert>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('governance.breach.log.title')}</CardTitle>
          <CardDescription>{t('governance.breach.log.help')}</CardDescription>
        </CardHeader>
        <CardContent>
          {actions.data ? (
            <ActionsLog
              t={t}
              actions={actions.data.data}
              notices={notices.data?.data ?? []}
              names={names}
            />
          ) : (
            <Alert variant="info">{t('governance.breach.log.cannotSee')}</Alert>
          )}
        </CardContent>
      </Card>

      {mayApprove && !closed && !ruledOut ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('governance.breach.extension.title')}</CardTitle>
            <CardDescription>{t('governance.breach.extension.help')}</CardDescription>
          </CardHeader>
          <CardContent>
            <ExtensionForm incidentId={i.id} />
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
