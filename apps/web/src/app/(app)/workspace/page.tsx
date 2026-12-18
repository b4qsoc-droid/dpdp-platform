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
import { formatDate, ROLE_LABELS } from '@/lib/format';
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

/** Counts ACTIVE members by reading the member list page by page (the API has no count endpoint). */
async function countMembers(): Promise<{ count: number } | { denied: true }> {
  let cursor: string | null = null;
  let count = 0;
  for (let page = 0; page < 50; page += 1) {
    const result: Awaited<ReturnType<typeof api<Schemas['MemberPage']>>> = await api<
      Schemas['MemberPage']
    >('GET', `/api/v1/tenant/members?limit=100${cursor ? `&cursor=${cursor}` : ''}`);
    if (!result.data) return { denied: true };
    count += result.data.data.filter((m) => m.status === 'ACTIVE').length;
    cursor = result.data.next_cursor;
    if (!cursor) break;
  }
  return { count };
}

export default async function WorkspaceHome() {
  const { membership } = await requireWorkspace();
  const [subscription, members, notifications] = await Promise.all([
    api<Schemas['TenantSubscription']>('GET', '/api/v1/tenant/subscription'),
    countMembers(),
    api<Schemas['NotificationPage']>('GET', '/api/v1/tenant/notifications?limit=10'),
  ]);
  const plan = subscription.data;
  const enabledModules = (plan?.entitlements ?? []).filter(
    (e) => e.enabled && e.feature_key.startsWith('module.'),
  );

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
              {'count' in members ? members.count : 'Not visible'}
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-1 text-sm">
            {'count' in members ? (
              <p className="text-muted-foreground">Active members of this workspace.</p>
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

      <Card>
        <CardHeader>
          <CardTitle>Privacy modules</CardTitle>
          <CardDescription>
            Consent, notices, requests, records of processing and more.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          <EmptyState title="Not built yet">
            None of the privacy modules has a screen yet. This build covers accounts, workspaces,
            teams and the Super Admin console only.
          </EmptyState>
          {enabledModules.length > 0 ? (
            <p className="text-sm text-muted-foreground">
              Included in your plan once they exist:{' '}
              {enabledModules.map((m) => m.feature_key.replace('module.', '')).join(', ')}.
            </p>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
