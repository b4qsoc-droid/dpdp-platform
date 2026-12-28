import type { Schemas } from '@dpdp/shared-types';
import {
  Button,
  Card,
  CardContent,
  EmptyState,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  buttonVariants,
} from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Field } from '@/components/field';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { cursorParam } from '@/lib/governance';
import { requireStaff } from '@/lib/session';
import { TenantStatusBadge } from './status-badge';
import { getT } from '@/i18n/server';
import { failPage } from '@/lib/page-status';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.tenants') };
}

const STATUSES: Schemas['TenantStatus'][] = [
  'PENDING_VERIFICATION',
  'PROVISIONED',
  'CONFIGURING',
  'ACTIVE',
  'SUSPENDED',
  'OFFBOARDING',
  'CLOSED',
];

export default async function AdminTenantsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; cursor?: string }>;
}) {
  await requireStaff();
  const { status, cursor: rawCursor } = await searchParams;
  const filter = STATUSES.find((s) => s === status);
  const query = new URLSearchParams({ limit: '25' });
  if (filter) query.set('status', filter);
  // As on the governance pages: only a UUID is passed on. A malformed cursor (edited or truncated in the
  // address bar) shows the first page, instead of the API's 400 turning the page into an error (HTTP 500).
  const cursor = cursorParam(rawCursor);
  if (cursor) query.set('cursor', cursor);
  const result = await api<Schemas['PlatformTenantPage']>(
    'GET',
    `/api/v1/admin/tenants?${query.toString()}`,
  );
  if (!result.data) failPage(result);
  const page = result.data;
  const t = await getT();
  const nextQuery = new URLSearchParams();
  if (filter) nextQuery.set('status', filter);
  if (page?.next_cursor) nextQuery.set('cursor', page.next_cursor);

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('admin.tenants.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('admin.tenants.intro')}</p>
      </div>

      <form method="get" className="flex flex-wrap items-end gap-3">
        <Field id="status" label={t('controls.col.status')}>
          <Select id="status" name="status" defaultValue={filter ?? ''} className="w-56">
            <option value="">{t('admin.tenants.allStatuses')}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`labels.tenantStatus.${s}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Button type="submit" variant="outline">
          {t('admin.tenants.filter')}
        </Button>
      </form>

      {page.data.length === 0 ? (
        <EmptyState
          title={
            filter ? t('admin.tenants.noneWithStatus', { status: filter }) : t('admin.tenants.none')
          }
        >
          {t('admin.tenants.noneHint')}
        </EmptyState>
      ) : (
        <Card>
          <CardContent className="p-2">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('team.col.name')}</TableHead>
                  <TableHead>{t('admin.tenants.col.address')}</TableHead>
                  <TableHead>{t('controls.col.status')}</TableHead>
                  <TableHead>{t('dashboard.members')}</TableHead>
                  <TableHead>{t('plan.metricApplications')}</TableHead>
                  <TableHead>{t('admin.tenants.col.created')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody data-testid="tenant-rows">
                {page.data.map((tenant) => (
                  <TableRow key={tenant.id}>
                    <TableCell>
                      <Link
                        className="font-medium text-primary underline-offset-2 hover:underline"
                        href={`/admin/tenants/${tenant.id}`}
                      >
                        {tenant.name}
                      </Link>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{tenant.slug}</TableCell>
                    <TableCell>
                      <TenantStatusBadge status={tenant.status} />
                    </TableCell>
                    <TableCell>{tenant.active_members}</TableCell>
                    <TableCell>{tenant.applications}</TableCell>
                    <TableCell>{formatDate(tenant.created_at)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
      {page?.next_cursor ? (
        <Link
          className={buttonVariants({ variant: 'outline' })}
          href={`/admin?${nextQuery.toString()}`}
        >
          {t('admin.tenants.nextPage')}
        </Link>
      ) : null}
    </div>
  );
}
