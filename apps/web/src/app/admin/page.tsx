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
import { requireStaff } from '@/lib/session';
import { TenantStatusBadge } from './status-badge';

export const metadata: Metadata = { title: 'Tenants' };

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
  const { status, cursor } = await searchParams;
  const filter = STATUSES.find((s) => s === status);
  const query = new URLSearchParams({ limit: '25' });
  if (filter) query.set('status', filter);
  if (cursor) query.set('cursor', cursor);
  const result = await api<Schemas['PlatformTenantPage']>(
    'GET',
    `/api/v1/admin/tenants?${query.toString()}`,
  );
  const page = result.data;
  const nextQuery = new URLSearchParams();
  if (filter) nextQuery.set('status', filter);
  if (page?.next_cursor) nextQuery.set('cursor', page.next_cursor);

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Tenants</h1>
        <p className="text-sm text-muted-foreground">
          Lifecycle data and counts only. Operators never see a workspace&apos;s content. Opening a
          workspace needs a support grant approved by its client admin.
        </p>
      </div>

      <form method="get" className="flex flex-wrap items-end gap-3">
        <Field id="status" label="Status">
          <Select id="status" name="status" defaultValue={filter ?? ''} className="w-56">
            <option value="">All statuses</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </Select>
        </Field>
        <Button type="submit" variant="outline">
          Filter
        </Button>
      </form>

      {!page ? (
        <EmptyState title="The tenant list could not be loaded">
          {result.error?.message ?? 'Try again.'}
        </EmptyState>
      ) : page.data.length === 0 ? (
        <EmptyState title={filter ? `No ${filter} tenants` : 'No tenants yet'}>
          Workspaces appear here when a customer creates one.
        </EmptyState>
      ) : (
        <Card>
          <CardContent className="p-2">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Address</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Members</TableHead>
                  <TableHead>Applications</TableHead>
                  <TableHead>Created</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody data-testid="tenant-rows">
                {page.data.map((t) => (
                  <TableRow key={t.id}>
                    <TableCell>
                      <Link
                        className="font-medium text-primary underline-offset-2 hover:underline"
                        href={`/admin/tenants/${t.id}`}
                      >
                        {t.name}
                      </Link>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{t.slug}</TableCell>
                    <TableCell>
                      <TenantStatusBadge status={t.status} />
                    </TableCell>
                    <TableCell>{t.active_members}</TableCell>
                    <TableCell>{t.applications}</TableCell>
                    <TableCell>{formatDate(t.created_at)}</TableCell>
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
          Next page
        </Link>
      ) : null}
    </div>
  );
}
