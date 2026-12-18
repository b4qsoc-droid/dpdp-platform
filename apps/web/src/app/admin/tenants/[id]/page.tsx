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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { requireStaff } from '@/lib/session';
import { TenantStatusBadge } from '../../status-badge';
import { LifecycleActions } from './lifecycle-actions';
import { SubscriptionForm } from './subscription-form';

export const metadata: Metadata = { title: 'Tenant' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function AdminTenantPage({ params }: { params: Promise<{ id: string }> }) {
  await requireStaff();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const [detail, plans] = await Promise.all([
    api<Schemas['PlatformTenantDetail']>('GET', `/api/v1/admin/tenants/${id}`),
    api<Schemas['PlatformPlanList']>('GET', '/api/v1/admin/plans'),
  ]);
  if (detail.status === 404) notFound();
  if (!detail.data) {
    return (
      <Alert variant="destructive">
        {detail.error?.message ?? 'The tenant could not be loaded.'}
      </Alert>
    );
  }
  const t = detail.data;
  return (
    <div className="grid gap-6">
      <div>
        <Link className="text-sm text-primary underline" href="/admin">
          All tenants
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold" data-testid="tenant-name">
            {t.name}
          </h1>
          <span data-testid="tenant-status">
            <TenantStatusBadge status={t.status} />
          </span>
        </div>
        <p className="font-mono text-xs text-muted-foreground">{t.slug}</p>
      </div>

      <Alert variant="info">
        This page shows lifecycle and subscription metadata only. A workspace&apos;s content is
        never shown to operators; entering a workspace needs a support grant its client admin
        approves.
      </Alert>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Lifecycle</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-1 text-sm">
            <p>Created: {formatDateTime(t.created_at)}</p>
            {t.suspended_at ? <p>Suspended: {formatDateTime(t.suspended_at)}</p> : null}
            {t.suspended_reason ? (
              <p>
                Suspension reason (staff only):{' '}
                <span data-testid="suspended-reason">{t.suspended_reason}</span>
              </p>
            ) : null}
            {t.offboarding_at ? <p>Offboarding since: {formatDateTime(t.offboarding_at)}</p> : null}
            {t.closed_at ? <p>Closed: {formatDateTime(t.closed_at)}</p> : null}
            <div className="mt-3">
              <LifecycleActions tenantId={t.id} status={t.status} />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Subscription</CardTitle>
            <CardDescription>Manual activation: online payment is not built yet.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 text-sm">
            {t.subscription ? (
              <div className="grid gap-1" data-testid="subscription">
                <p>
                  Plan: <strong>{t.subscription.plan_name}</strong> ({t.subscription.plan_code})
                </p>
                <p>
                  Status: <Badge variant="secondary">{t.subscription.status}</Badge>
                </p>
                <p>Started: {formatDateTime(t.subscription.starts_at)}</p>
                {t.subscription.trial_ends_at ? (
                  <p>Trial ends: {formatDateTime(t.subscription.trial_ends_at)}</p>
                ) : null}
                {t.subscription.current_period_end ? (
                  <p>Paid until: {formatDateTime(t.subscription.current_period_end)}</p>
                ) : null}
              </div>
            ) : (
              <p className="text-muted-foreground">This tenant has no subscription.</p>
            )}
            <SubscriptionForm
              tenantId={t.id}
              isTrial={t.subscription?.status === 'TRIALING'}
              plans={(plans.data?.data ?? []).filter((p) => p.is_active && !p.is_trial)}
            />
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Entitlement overrides</CardTitle>
        </CardHeader>
        <CardContent>
          {t.entitlement_overrides.length === 0 ? (
            <EmptyState title="No overrides">
              The plan alone decides what this tenant may use.
            </EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Feature</TableHead>
                  <TableHead>Enabled</TableHead>
                  <TableHead>Limit</TableHead>
                  <TableHead>Expires</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {t.entitlement_overrides.map((o) => (
                  <TableRow key={o.id}>
                    <TableCell>{o.feature_key}</TableCell>
                    <TableCell>{o.enabled ? 'Yes' : 'No'}</TableCell>
                    <TableCell>{o.limit_value ?? '–'}</TableCell>
                    <TableCell>{formatDateTime(o.expires_at)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <p className="mt-2 text-xs text-muted-foreground">
            Setting overrides and requesting support access have API routes but no screen yet.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Support access grants</CardTitle>
        </CardHeader>
        <CardContent>
          {t.support_access.length === 0 ? (
            <EmptyState title="No support access requested" />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Requested</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Minutes</TableHead>
                  <TableHead>Write</TableHead>
                  <TableHead>Expires</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {t.support_access.map((g) => (
                  <TableRow key={g.id}>
                    <TableCell>{formatDateTime(g.requested_at)}</TableCell>
                    <TableCell>{g.status}</TableCell>
                    <TableCell>{g.requested_duration_minutes}</TableCell>
                    <TableCell>{g.allow_write ? 'Yes' : 'No'}</TableCell>
                    <TableCell>{formatDateTime(g.expires_at)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
