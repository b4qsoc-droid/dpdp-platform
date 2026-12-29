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
import {
  BarChart,
  DonutChart,
  Gauge,
  MeterBar,
  type ChartPart,
  type Tone,
} from '@/components/charts';
import { getT } from '@/i18n/server';
import { departmentOwnerCanOpen, governanceReadable, roleMay } from '@/lib/role-hints';
import type { Membership } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.workspace') };
}

const subscriptionLabel = (t: WebTranslator, s: Schemas['EffectiveSubscriptionStatus']) =>
  t(`labels.subscriptionStatus.${s}`);

type Dashboard = Schemas['Dashboard'];
type Section = keyof Dashboard['unavailable'];

/**
 * The order of the controls donut and its legend. Chosen so that no two neighbouring segments (the ring
 * closes, so the last touches the first) have colours that are hard to tell apart: amber (partial)
 * next to peach (gap), or peach next to red (failed), is nearly the same colour in dark mode, even
 * with full colour vision. Checked with the dataviz palette validator in light and dark mode.
 */
const CONTROL_ORDER: Array<Schemas['ControlStatus']> = [
  'VERIFIED',
  'IN_REVIEW',
  'GAP',
  'EXPIRED',
  'PARTIAL',
  'FAILED',
  'UNKNOWN',
];

/** "a, b and c" in the reader's language, for a chart's accessible name. */
function listOf(t: WebTranslator, parts: ChartPart[]): string {
  return new Intl.ListFormat(t.locale, { style: 'long', type: 'conjunction' }).format(
    parts.map((p) => t('dashboard.chart.part', { label: p.label, count: p.value })),
  );
}

/** Chart colour per control status; the label and count are always shown beside it. */
const CONTROL_TONE: Record<Schemas['ControlStatus'], Tone> = {
  VERIFIED: 'success',
  IN_REVIEW: 'info',
  PARTIAL: 'warning',
  GAP: 'attention',
  FAILED: 'destructive',
  EXPIRED: 'lavender',
  UNKNOWN: 'planned',
};

/** An honest empty state: names why there is nothing to show instead of showing a zero or a dash. */
function Unavailable({
  t,
  dashboard,
  section,
  linkCompliance = true,
}: {
  t: WebTranslator;
  dashboard: Dashboard | null;
  section: Section;
  /** False for a role that cannot open Compliance: no link to a page that only says "no access". */
  linkCompliance?: boolean;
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
      {reason === 'NO_ASSESSMENT' && linkCompliance ? (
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

/**
 * A static checklist for a new workspace (U06): links to real screens, each shown only to a role that
 * can act there. It reads only what Home already loads and disappears once a first assessment exists.
 */
function FirstSteps({ t, role }: { t: WebTranslator; role: Membership['role'] }) {
  const steps = [
    { key: 'team', href: '/settings/team', show: roleMay(role, 'manage', 'tenant_admin') },
    { key: 'purposes', href: '/consent/purposes', show: roleMay(role, 'create', 'consent') },
    { key: 'notices', href: '/consent/notices', show: roleMay(role, 'create', 'notices') },
    { key: 'assessment', href: '/compliance', show: roleMay(role, 'create', 'compliance') },
    {
      key: 'evidence',
      href: '/governance/evidence',
      show: roleMay(role, 'create', 'evidence') && governanceReadable(role),
    },
    { key: 'reports', href: '/reports', show: roleMay(role, 'read', 'reports') },
  ].filter((s) => s.show);
  if (steps.length === 0) return null;
  return (
    <Card data-testid="first-steps">
      <CardHeader>
        <CardTitle>{t('dashboard.firstSteps.title')}</CardTitle>
        <CardDescription>{t('dashboard.firstSteps.hint')}</CardDescription>
      </CardHeader>
      <CardContent>
        <ol className="grid list-decimal gap-2 pl-5 text-sm">
          {steps.map((s) => (
            <li key={s.key} data-testid={`first-step-${s.key}`}>
              <Link className="font-medium text-primary underline" href={s.href}>
                {t(`dashboard.firstSteps.${s.key}`)}
              </Link>
              <span className="text-muted-foreground">
                {' '}
                {t(`dashboard.firstSteps.${s.key}Hint`)}
              </span>
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}

function Figure({ label, value, testId }: { label: string; value: number; testId: string }) {
  return (
    <div>
      <p
        className="font-heading text-2xl font-semibold text-foreground tabular-nums"
        data-testid={testId}
      >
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
  // Open tasks by due date (the dashboard has no breakdown by priority or status). Overdue (due before
  // now) and due this week (from now, within 7 days) are disjoint subsets of the open tasks, so the
  // rest are due later or have no due date. No chart when nothing is open.
  const taskParts: ChartPart[] | null =
    tasks && tasks.open_count > 0
      ? [
          {
            key: 'overdue',
            label: t('dashboard.overdue'),
            value: tasks.overdue_count,
            tone: 'attention',
            testId: 'tasks-overdue',
          },
          {
            key: 'week',
            label: t('dashboard.dueThisWeek'),
            value: tasks.due_this_week_count,
            tone: 'warning',
            testId: 'tasks-due-week',
          },
          {
            key: 'later',
            label: t('dashboard.dueLaterOrNone'),
            value: Math.max(0, tasks.open_count - tasks.overdue_count - tasks.due_this_week_count),
            tone: 'info',
            testId: 'tasks-due-later',
          },
        ]
      : null;
  const controlParts: ChartPart[] | null = controls
    ? CONTROL_ORDER.map((status) => ({
        key: status,
        label: t(STATUS_LABEL_KEY[status]),
        value: controls.by_status[status] ?? 0,
        tone: CONTROL_TONE[status],
        testId: `controls-${status}`,
      }))
    : null;
  // Controls counted by status: those not approved as not applicable.
  const countedControls = controlParts ? controlParts.reduce((sum, p) => sum + p.value, 0) : 0;
  // A department owner cannot open Compliance, Team or the plan: no links that end in "no access" (U08).
  const opens = departmentOwnerCanOpen(membership.role);
  // 403: the plan is not part of this role's access, which is not a loading failure.
  const planHidden = !plan && subscription.status === 403;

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

      {dashboard?.unavailable.readiness === 'NO_ASSESSMENT' ? (
        <FirstSteps t={t} role={membership.role} />
      ) : null}

      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader>
            <CardDescription>{t('dashboard.plan')}</CardDescription>
            <CardTitle data-testid="plan-name">
              {planHidden ? t('dashboard.notVisible') : (plan?.plan?.name ?? t('dashboard.noPlan'))}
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
              <p className="text-muted-foreground" data-testid="plan-unavailable">
                {planHidden ? t('dashboard.planNotVisible') : t('dashboard.planFailed')}
              </p>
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
            {opens ? (
              <Link className="text-primary underline" href="/settings/team">
                {t('nav.team')}
              </Link>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardDescription>{t('dashboard.status')}</CardDescription>
            <CardTitle data-testid="tenant-status">
              {t(`labels.tenantStatus.${membership.tenant_status}`)}
            </CardTitle>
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
              <div className="flex flex-wrap items-center gap-6">
                <Gauge
                  percent={readiness.score_percent}
                  label={t('dashboard.chart.readinessAria', { score: readiness.score_percent })}
                >
                  <p
                    className="font-heading text-2xl font-bold text-foreground tabular-nums"
                    data-testid="readiness-score"
                  >
                    {readiness.score_percent}%
                  </p>
                </Gauge>
                <div className="grid min-w-48 flex-1 gap-2">
                  <p className="text-sm text-muted-foreground">
                    {t('dashboard.verifiedOf', {
                      verified: readiness.verified_count,
                      applicable: readiness.applicable_count,
                    })}
                  </p>
                  <MeterBar
                    value={readiness.verified_count}
                    max={readiness.applicable_count}
                    tone="success"
                  />
                  <p>
                    <Badge
                      variant={readiness.ready_for_final_assessment ? 'success' : 'warning'}
                      data-testid="readiness-state"
                      dot
                    >
                      {readiness.ready_for_final_assessment
                        ? t('dashboard.noBlockers')
                        : t.plural('dashboard.blockers', readiness.blocker_count)}
                    </Badge>
                  </p>
                </div>
              </div>
              {readiness.blockers.length > 0 ? (
                <ul className="grid gap-1" data-testid="readiness-blockers">
                  {readiness.blockers.map((b) => (
                    <li key={b.control_id}>
                      <span className="font-medium">{b.control_code}</span>{' '}
                      <span className="text-muted-foreground">
                        {b.reason in STATUS_LABEL_KEY
                          ? t('readiness.mandatoryIs', {
                              status: t(
                                STATUS_LABEL_KEY[b.reason as keyof typeof STATUS_LABEL_KEY],
                              ).toLocaleLowerCase(t.locale),
                            })
                          : t('readiness.mandatoryNotVerified')}
                      </span>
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
            <Unavailable t={t} dashboard={dashboard} section="readiness" linkCompliance={opens} />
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
                <Figure label={t('dashboard.open')} value={tasks.open_count} testId="tasks-open" />
                {taskParts ? (
                  <div className="grid gap-2">
                    <p className="text-sm font-medium text-foreground">
                      {t('dashboard.chart.tasksTitle')}
                    </p>
                    <BarChart
                      parts={taskParts}
                      label={t('dashboard.chart.tasksAria', { list: listOf(t, taskParts) })}
                    />
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground" data-testid="tasks-none-open">
                    {t('dashboard.noOpenTasks')}
                  </p>
                )}
                {opens ? (
                  <Link className="text-sm text-primary underline" href="/compliance/tasks">
                    {t('dashboard.tasks')}
                  </Link>
                ) : null}
              </>
            ) : (
              <Unavailable t={t} dashboard={dashboard} section="tasks" linkCompliance={opens} />
            )}
          </CardContent>
        </Card>

        <Card data-testid="dashboard-controls">
          <CardHeader>
            <CardTitle>{t('dashboard.controls')}</CardTitle>
            <CardDescription>{t('dashboard.controlsHint')}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            {controls && controlParts ? (
              <>
                {countedControls > 0 ? (
                  <DonutChart
                    parts={controlParts}
                    label={t('dashboard.chart.controlsAria', { list: listOf(t, controlParts) })}
                    shareLabel={(percent) => t('dashboard.chart.share', { percent })}
                    center={
                      <>
                        <span className="font-heading text-2xl font-bold text-foreground tabular-nums">
                          {countedControls}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {t.plural('dashboard.chart.controlsCenter', countedControls)}
                        </span>
                      </>
                    }
                  />
                ) : (
                  <p className="text-sm text-muted-foreground" data-testid="controls-none">
                    {t('dashboard.noControls')}
                  </p>
                )}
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
              <Unavailable t={t} dashboard={dashboard} section="controls" linkCompliance={opens} />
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
