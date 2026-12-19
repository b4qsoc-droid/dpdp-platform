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
import { api } from '@/lib/api';
import type { WebTranslator } from '@/i18n/config';
import { READINESS_LABEL_KEY, STATUS_LABEL_KEY } from '@/lib/compliance-labels';
import { formatDate, formatDateTime, roleLabel } from '@/lib/format';
import { requireWorkspace } from '@/lib/session';
import { NotificationList } from './notification-list';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.workspace') };
}

const subscriptionLabel = (t: WebTranslator, s: Schemas['EffectiveSubscriptionStatus']) =>
  t(`labels.subscriptionStatus.${s}`);

type Dashboard = Schemas['Dashboard'];
type Section = keyof Dashboard['unavailable'];

const CONTROL_ORDER: Array<Schemas['ControlStatus']> = [
  'VERIFIED',
  'IN_REVIEW',
  'PARTIAL',
  'GAP',
  'FAILED',
  'EXPIRED',
  'UNKNOWN',
];

/** An honest empty state: names why there is nothing to show instead of showing a zero or a dash. */
function Unavailable({
  t,
  dashboard,
  section,
}: {
  t: WebTranslator;
  dashboard: Dashboard | null;
  section: Section;
}) {
  const reason = dashboard?.unavailable[section];
  const text =
    reason === 'NOT_PERMITTED'
      ? t('dashboard.unavailable.notPermitted')
      : reason === 'NOT_IN_PLAN'
        ? t('dashboard.unavailable.notInPlan')
        : reason === 'NO_ASSESSMENT'
          ? t('dashboard.unavailable.noAssessment')
          : t('dashboard.unavailable.failed');
  return (
    <p className="text-sm text-muted-foreground" data-testid={`dashboard-${section}-empty`}>
      {text}
      {reason === 'NO_ASSESSMENT' ? (
        <>
          {' '}
          <Link className="text-primary underline" href="/compliance">
            {t('nav.compliance')}
          </Link>
        </>
      ) : null}
    </p>
  );
}

function Figure({ label, value, testId }: { label: string; value: number; testId: string }) {
  return (
    <div>
      <p className="text-2xl font-semibold tabular-nums" data-testid={testId}>
        {value}
      </p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}

export default async function WorkspaceHome() {
  const { membership } = await requireWorkspace();
  const [subscription, dashboardResult, notifications] = await Promise.all([
    api<Schemas['TenantSubscription']>('GET', '/api/v1/tenant/subscription'),
    api<Dashboard>('GET', '/api/v1/dashboard'),
    api<Schemas['NotificationPage']>('GET', '/api/v1/tenant/notifications?limit=10'),
  ]);
  const plan = subscription.data;
  const dashboard = dashboardResult.data;
  const readiness = dashboard?.readiness ?? null;
  const tasks = dashboard?.tasks ?? null;
  const controls = dashboard?.controls ?? null;
  const t = await getT();

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold" data-testid="workspace-heading">
          {membership.tenant_name}
        </h1>
        <p className="text-sm text-muted-foreground">
          {t('dashboard.yourRole', { role: roleLabel(t, membership.role) })}
        </p>
      </div>

      {membership.tenant_status === 'SUSPENDED' ? (
        <Alert variant="destructive">{t('dashboard.suspended')}</Alert>
      ) : null}
      {plan && !plan.writable && membership.tenant_status !== 'SUSPENDED' ? (
        <Alert variant="warning">
          {t('dashboard.notWritable', {
            status: subscriptionLabel(t, plan.status).toLocaleLowerCase(t.locale),
          })}
        </Alert>
      ) : null}

      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader>
            <CardDescription>{t('dashboard.plan')}</CardDescription>
            <CardTitle data-testid="plan-name">
              {plan?.plan?.name ?? t('dashboard.noPlan')}
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-1 text-sm">
            {plan ? (
              <>
                <p>
                  <Badge variant={plan.writable ? 'success' : 'warning'} data-testid="plan-status">
                    {subscriptionLabel(t, plan.status)}
                  </Badge>
                </p>
                {plan.status === 'TRIALING' || plan.trial_ends_at ? (
                  <p data-testid="trial-end">
                    {t('dashboard.trialEnds', { date: formatDate(plan.trial_ends_at) })}
                  </p>
                ) : null}
                {plan.current_period_end ? (
                  <p>{t('dashboard.paidUntil', { date: formatDate(plan.current_period_end) })}</p>
                ) : null}
                <Link className="text-primary underline" href="/settings/subscription">
                  {t('dashboard.planDetails')}
                </Link>
              </>
            ) : (
              <p className="text-muted-foreground">{t('dashboard.planFailed')}</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardDescription>{t('dashboard.members')}</CardDescription>
            <CardTitle data-testid="member-count">
              {dashboard?.members ? dashboard.members.active_count : t('dashboard.notVisible')}
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-1 text-sm">
            {dashboard?.members ? (
              <p className="text-muted-foreground">
                {t('dashboard.activeMembers')}
                {dashboard.invitations ? (
                  <>
                    {' '}
                    {t.richPlural(
                      'dashboard.pendingInvitations',
                      dashboard.invitations.pending_count,
                      {
                        n: (chunks) => <span data-testid="pending-invitations">{chunks}</span>,
                      },
                    )}
                  </>
                ) : null}
              </p>
            ) : (
              <p className="text-muted-foreground">{t('dashboard.membersNotVisible')}</p>
            )}
            <Link className="text-primary underline" href="/settings/team">
              {t('nav.team')}
            </Link>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardDescription>{t('dashboard.status')}</CardDescription>
            <CardTitle data-testid="tenant-status">{membership.tenant_status}</CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            {t('dashboard.statusHint')}
          </CardContent>
        </Card>
      </div>

      {dashboardResult.ok ? null : <Alert variant="warning">{t('dashboard.figuresFailed')}</Alert>}

      <Card data-testid="dashboard-readiness">
        <CardHeader>
          <CardDescription>{t(READINESS_LABEL_KEY)}</CardDescription>
          <CardTitle>{t('dashboard.readiness')}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 text-sm">
          {readiness ? (
            <>
              <div className="flex flex-wrap items-end gap-6">
                <div>
                  <p className="text-3xl font-semibold tabular-nums" data-testid="readiness-score">
                    {readiness.score_percent}%
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t('dashboard.verifiedOf', {
                      verified: readiness.verified_count,
                      applicable: readiness.applicable_count,
                    })}
                  </p>
                </div>
                <p>
                  <Badge
                    variant={readiness.ready_for_final_assessment ? 'success' : 'warning'}
                    data-testid="readiness-state"
                  >
                    {readiness.ready_for_final_assessment
                      ? t('dashboard.noBlockers')
                      : t.plural('dashboard.blockers', readiness.blocker_count)}
                  </Badge>
                </p>
              </div>
              {readiness.blockers.length > 0 ? (
                <ul className="grid gap-1" data-testid="readiness-blockers">
                  {readiness.blockers.map((b) => (
                    <li key={b.control_id}>
                      <span className="font-medium">{b.control_code}</span>{' '}
                      <span className="text-muted-foreground">{b.reason}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
              <p className="text-xs text-muted-foreground">
                {t('dashboard.catalogueComputed', {
                  framework: readiness.catalogue.framework_code,
                  version: readiness.catalogue.version,
                  computed: formatDateTime(readiness.computed_at),
                })}
              </p>
              <Link className="text-primary underline" href="/compliance/readiness">
                {t('dashboard.readinessDetails')}
              </Link>
            </>
          ) : (
            <Unavailable t={t} dashboard={dashboard} section="readiness" />
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Card data-testid="dashboard-tasks">
          <CardHeader>
            <CardTitle>{t('dashboard.tasks')}</CardTitle>
            <CardDescription>{t('dashboard.tasksHint')}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            {tasks ? (
              <>
                <div className="grid grid-cols-3 gap-3">
                  <Figure
                    label={t('dashboard.open')}
                    value={tasks.open_count}
                    testId="tasks-open"
                  />
                  <Figure
                    label={t('dashboard.overdue')}
                    value={tasks.overdue_count}
                    testId="tasks-overdue"
                  />
                  <Figure
                    label={t('dashboard.dueThisWeek')}
                    value={tasks.due_this_week_count}
                    testId="tasks-due-week"
                  />
                </div>
                <Link className="text-sm text-primary underline" href="/compliance/tasks">
                  {t('dashboard.tasks')}
                </Link>
              </>
            ) : (
              <Unavailable t={t} dashboard={dashboard} section="tasks" />
            )}
          </CardContent>
        </Card>

        <Card data-testid="dashboard-controls">
          <CardHeader>
            <CardTitle>{t('dashboard.controls')}</CardTitle>
            <CardDescription>{t('dashboard.controlsHint')}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            {controls ? (
              <>
                <ul className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm">
                  {CONTROL_ORDER.map((status) => (
                    <li key={status} className="flex justify-between gap-2">
                      <span>{t(STATUS_LABEL_KEY[status])}</span>
                      <span className="tabular-nums" data-testid={`controls-${status}`}>
                        {controls.by_status[status] ?? 0}
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-muted-foreground">
                  {controls.not_applicable_approved_count > 0
                    ? t('dashboard.controlsTotalWithNa', {
                        total: controls.total_count,
                        na: controls.not_applicable_approved_count,
                      })
                    : t('dashboard.controlsTotal', { total: controls.total_count })}
                </p>
                <Link className="text-sm text-primary underline" href="/compliance/controls">
                  {t('dashboard.controls')}
                </Link>
              </>
            ) : (
              <Unavailable t={t} dashboard={dashboard} section="controls" />
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t('dashboard.notifications')}</CardTitle>
          <CardDescription>{t('dashboard.notificationsHint')}</CardDescription>
        </CardHeader>
        <CardContent>
          {notifications.data && notifications.data.data.length > 0 ? (
            <NotificationList items={notifications.data.data} />
          ) : (
            <EmptyState title={t('dashboard.noNotifications')}>
              {notifications.data
                ? t('dashboard.noNotificationsHint')
                : t('dashboard.notificationsFailed')}
            </EmptyState>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
