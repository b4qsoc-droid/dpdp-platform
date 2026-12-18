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
import { READINESS_LABEL, STATUS_LABEL as CONTROL_STATUS_LABEL } from '@/lib/compliance-labels';
import { formatDate, formatDateTime, ROLE_LABELS } from '@/lib/format';
import { requireWorkspace } from '@/lib/session';
import { NotificationList } from './notification-list';

export const metadata: Metadata = { title: 'Workspace' };

const STATUS_LABEL: Record<Schemas['EffectiveSubscriptionStatus'], string> = {
  TRIALING: 'Trial',
  ACTIVE: 'Active',
  EXPIRED: 'Expired',
  SUSPENDED: 'Suspended',
  CANCELLED: 'Cancelled',
  NONE: 'No subscription',
};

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
function Unavailable({ dashboard, section }: { dashboard: Dashboard | null; section: Section }) {
  const reason = dashboard?.unavailable[section];
  const text =
    reason === 'NOT_PERMITTED'
      ? "This is not part of your role's access."
      : reason === 'NOT_IN_PLAN'
        ? 'This is not included in your plan.'
        : reason === 'NO_ASSESSMENT'
          ? 'No assessment has been started yet, so there is nothing to count.'
          : 'The figures could not be loaded.';
  return (
    <p className="text-sm text-muted-foreground" data-testid={`dashboard-${section}-empty`}>
      {text}
      {reason === 'NO_ASSESSMENT' ? (
        <>
          {' '}
          <Link className="text-primary underline" href="/compliance">
            Compliance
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

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold" data-testid="workspace-heading">
          {membership.tenant_name}
        </h1>
        <p className="text-sm text-muted-foreground">
          Your role: {ROLE_LABELS[membership.role] ?? membership.role}
        </p>
      </div>

      {membership.tenant_status === 'SUSPENDED' ? (
        <Alert variant="destructive">
          This workspace is suspended. You can still read and export your data; changes are paused
          until platform operations reactivate it.
        </Alert>
      ) : null}
      {plan && !plan.writable && membership.tenant_status !== 'SUSPENDED' ? (
        <Alert variant="warning">
          Your subscription is {STATUS_LABEL[plan.status].toLowerCase()}: existing data stays
          readable, but changes are paused.
        </Alert>
      ) : null}

      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader>
            <CardDescription>Plan</CardDescription>
            <CardTitle data-testid="plan-name">{plan?.plan?.name ?? 'No plan'}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-1 text-sm">
            {plan ? (
              <>
                <p>
                  <Badge variant={plan.writable ? 'success' : 'warning'} data-testid="plan-status">
                    {STATUS_LABEL[plan.status]}
                  </Badge>
                </p>
                {plan.status === 'TRIALING' || plan.trial_ends_at ? (
                  <p data-testid="trial-end">Trial ends {formatDate(plan.trial_ends_at)}</p>
                ) : null}
                {plan.current_period_end ? (
                  <p>Paid until {formatDate(plan.current_period_end)}</p>
                ) : null}
                <Link className="text-primary underline" href="/settings/subscription">
                  Plan details
                </Link>
              </>
            ) : (
              <p className="text-muted-foreground">The plan could not be loaded.</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardDescription>Members</CardDescription>
            <CardTitle data-testid="member-count">
              {dashboard?.members ? dashboard.members.active_count : 'Not visible'}
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-1 text-sm">
            {dashboard?.members ? (
              <p className="text-muted-foreground">
                Active members of this workspace.
                {dashboard.invitations ? (
                  <>
                    {' '}
                    <span data-testid="pending-invitations">
                      {dashboard.invitations.pending_count}
                    </span>{' '}
                    pending{' '}
                    {dashboard.invitations.pending_count === 1 ? 'invitation' : 'invitations'}.
                  </>
                ) : null}
              </p>
            ) : (
              <p className="text-muted-foreground">
                The member list is not part of your role&apos;s access.
              </p>
            )}
            <Link className="text-primary underline" href="/settings/team">
              Team
            </Link>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardDescription>Status</CardDescription>
            <CardTitle data-testid="tenant-status">{membership.tenant_status}</CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            Lifecycle state of the workspace, set by platform operations.
          </CardContent>
        </Card>
      </div>

      {dashboardResult.ok ? null : (
        <Alert variant="warning">
          The workspace figures could not be loaded. Try again shortly.
        </Alert>
      )}

      <Card data-testid="dashboard-readiness">
        <CardHeader>
          <CardDescription>{READINESS_LABEL}</CardDescription>
          <CardTitle>Readiness</CardTitle>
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
                    {readiness.verified_count} of {readiness.applicable_count} applicable controls
                    verified
                  </p>
                </div>
                <p>
                  <Badge
                    variant={readiness.ready_for_final_assessment ? 'success' : 'warning'}
                    data-testid="readiness-state"
                  >
                    {readiness.ready_for_final_assessment
                      ? 'No blockers'
                      : `${readiness.blocker_count} ${readiness.blocker_count === 1 ? 'blocker' : 'blockers'}`}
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
                Catalogue {readiness.catalogue.framework_code} version {readiness.catalogue.version}{' '}
                · computed {formatDateTime(readiness.computed_at)}
              </p>
              <Link className="text-primary underline" href="/compliance/readiness">
                Readiness details
              </Link>
            </>
          ) : (
            <Unavailable dashboard={dashboard} section="readiness" />
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Card data-testid="dashboard-tasks">
          <CardHeader>
            <CardTitle>Tasks</CardTitle>
            <CardDescription>Open means open, in progress or blocked.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            {tasks ? (
              <>
                <div className="grid grid-cols-3 gap-3">
                  <Figure label="Open" value={tasks.open_count} testId="tasks-open" />
                  <Figure label="Overdue" value={tasks.overdue_count} testId="tasks-overdue" />
                  <Figure
                    label="Due this week"
                    value={tasks.due_this_week_count}
                    testId="tasks-due-week"
                  />
                </div>
                <Link className="text-sm text-primary underline" href="/compliance/tasks">
                  Tasks
                </Link>
              </>
            ) : (
              <Unavailable dashboard={dashboard} section="tasks" />
            )}
          </CardContent>
        </Card>

        <Card data-testid="dashboard-controls">
          <CardHeader>
            <CardTitle>Controls</CardTitle>
            <CardDescription>By status, in the current assessment.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            {controls ? (
              <>
                <ul className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm">
                  {CONTROL_ORDER.map((status) => (
                    <li key={status} className="flex justify-between gap-2">
                      <span>{CONTROL_STATUS_LABEL[status]}</span>
                      <span className="tabular-nums" data-testid={`controls-${status}`}>
                        {controls.by_status[status] ?? 0}
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-muted-foreground">
                  {controls.total_count} controls
                  {controls.not_applicable_approved_count > 0
                    ? `, ${controls.not_applicable_approved_count} approved as not applicable (not counted above)`
                    : ''}
                  .
                </p>
                <Link className="text-sm text-primary underline" href="/compliance/controls">
                  Controls
                </Link>
              </>
            ) : (
              <Unavailable dashboard={dashboard} section="controls" />
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Notifications</CardTitle>
          <CardDescription>Your own messages from this workspace.</CardDescription>
        </CardHeader>
        <CardContent>
          {notifications.data && notifications.data.data.length > 0 ? (
            <NotificationList items={notifications.data.data} />
          ) : (
            <EmptyState title="No notifications yet">
              {notifications.data
                ? 'Messages such as “your workspace is ready” appear here once the background worker has processed them (pnpm worker:start).'
                : 'They could not be loaded.'}
            </EmptyState>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
