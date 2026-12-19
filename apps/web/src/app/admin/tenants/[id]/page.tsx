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
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.tenant') };
}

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
  const t = await getT();
  if (!detail.data) {
    return (
      <Alert variant="destructive">{detail.error?.message ?? t('admin.tenant.loadFailed')}</Alert>
    );
  }
  const tenant = detail.data;
  return (
    <div className="grid gap-6">
      <div>
        <Link className="text-sm text-primary underline" href="/admin">
          {t('admin.tenant.all')}
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold" data-testid="tenant-name">
            {tenant.name}
          </h1>
          <span data-testid="tenant-status">
            <TenantStatusBadge status={tenant.status} />
          </span>
        </div>
        <p className="font-mono text-xs text-muted-foreground">{tenant.slug}</p>
      </div>

      <Alert variant="info">{t('admin.tenant.metadataOnly')}</Alert>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t('admin.tenant.lifecycle')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-1 text-sm">
            <p>{t('admin.tenant.created', { date: formatDateTime(tenant.created_at) })}</p>
            {tenant.suspended_at ? (
              <p>{t('admin.tenant.suspended', { date: formatDateTime(tenant.suspended_at) })}</p>
            ) : null}
            {tenant.suspended_reason ? (
              <p>
                {t('admin.tenant.suspensionReason')}{' '}
                <span data-testid="suspended-reason">{tenant.suspended_reason}</span>
              </p>
            ) : null}
            {tenant.offboarding_at ? (
              <p>
                {t('admin.tenant.offboarding', { date: formatDateTime(tenant.offboarding_at) })}
              </p>
            ) : null}
            {tenant.closed_at ? (
              <p>{t('admin.tenant.closed', { date: formatDateTime(tenant.closed_at) })}</p>
            ) : null}
            <div className="mt-3">
              <LifecycleActions tenantId={tenant.id} status={tenant.status} />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('admin.tenant.subscription')}</CardTitle>
            <CardDescription>{t('admin.tenant.manualActivation')}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 text-sm">
            {tenant.subscription ? (
              <div className="grid gap-1" data-testid="subscription">
                <p>
                  {t.rich(
                    'admin.tenant.planLine',
                    { b: (chunks) => <strong>{chunks}</strong> },
                    { name: tenant.subscription.plan_name, code: tenant.subscription.plan_code },
                  )}
                </p>
                <p>
                  {t('plan.status')} <Badge variant="secondary">{tenant.subscription.status}</Badge>
                </p>
                <p>{t('plan.started', { date: formatDateTime(tenant.subscription.starts_at) })}</p>
                {tenant.subscription.trial_ends_at ? (
                  <p>
                    {t('plan.trialEnds', {
                      date: formatDateTime(tenant.subscription.trial_ends_at),
                    })}
                  </p>
                ) : null}
                {tenant.subscription.current_period_end ? (
                  <p>
                    {t('plan.paidUntil', {
                      date: formatDateTime(tenant.subscription.current_period_end),
                    })}
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="text-muted-foreground">{t('admin.tenant.noSubscription')}</p>
            )}
            <SubscriptionForm
              tenantId={tenant.id}
              isTrial={tenant.subscription?.status === 'TRIALING'}
              plans={(plans.data?.data ?? []).filter((p) => p.is_active && !p.is_trial)}
            />
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t('admin.tenant.overrides')}</CardTitle>
        </CardHeader>
        <CardContent>
          {tenant.entitlement_overrides.length === 0 ? (
            <EmptyState title={t('admin.tenant.noOverrides')}>
              {t('admin.tenant.noOverridesHint')}
            </EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('plan.col.feature')}</TableHead>
                  <TableHead>{t('admin.tenant.col.enabled')}</TableHead>
                  <TableHead>{t('plan.col.limit')}</TableHead>
                  <TableHead>{t('team.col.expires')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tenant.entitlement_overrides.map((o) => (
                  <TableRow key={o.id}>
                    <TableCell>{o.feature_key}</TableCell>
                    <TableCell>{o.enabled ? t('common.yes') : t('common.no')}</TableCell>
                    <TableCell>{o.limit_value ?? '–'}</TableCell>
                    <TableCell>{formatDateTime(o.expires_at)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <p className="mt-2 text-xs text-muted-foreground">{t('admin.tenant.noScreenYet')}</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('admin.tenant.grants')}</CardTitle>
        </CardHeader>
        <CardContent>
          {tenant.support_access.length === 0 ? (
            <EmptyState title={t('admin.tenant.noGrants')} />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('reports.col.requested')}</TableHead>
                  <TableHead>{t('controls.col.status')}</TableHead>
                  <TableHead>{t('admin.tenant.col.minutes')}</TableHead>
                  <TableHead>{t('admin.tenant.col.write')}</TableHead>
                  <TableHead>{t('team.col.expires')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tenant.support_access.map((g) => (
                  <TableRow key={g.id}>
                    <TableCell>{formatDateTime(g.requested_at)}</TableCell>
                    <TableCell>{g.status}</TableCell>
                    <TableCell>{g.requested_duration_minutes}</TableCell>
                    <TableCell>{g.allow_write ? t('common.yes') : t('common.no')}</TableCell>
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
