import type { Schemas } from '@dpdp/shared-types';
import {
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
import { AccessDenied } from '@/components/access-denied';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import {
  DUE_DILIGENCE_LABEL,
  VENDOR_NEXT,
  VENDOR_ROLE_LABEL,
  VENDOR_STATUS_LABEL,
  cursorParam,
} from '@/lib/governance';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { StatusButtons } from './status-buttons';
import { VendorForm } from './vendor-form';

export const metadata: Metadata = { title: 'Vendors' };

const PAGE = 25;

export default async function VendorsPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const { membership } = await requireWorkspace();
  const cursor = cursorParam((await searchParams).cursor);
  const vendors = await api<Schemas['VendorPage']>(
    'GET',
    `/api/v1/vendors?limit=${PAGE}${cursor ? `&cursor=${cursor}` : ''}`,
  );
  if (!vendors.data) return <AccessDenied what="vendors" />;
  const mayCreate = roleMay(membership.role, 'create', 'vendors');
  const mayUpdate = roleMay(membership.role, 'update', 'vendors');

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Vendors</h1>
        <p className="text-sm text-muted-foreground">
          The companies that process personal data for you. This list records the vendor, its status
          and when it is next reviewed. Contracts and due-diligence records are not on this screen
          yet.
        </p>
      </div>

      {mayCreate ? (
        <Card>
          <CardHeader>
            <CardTitle>New vendor</CardTitle>
            <CardDescription>Do not enter personal contact details of people.</CardDescription>
          </CardHeader>
          <CardContent>
            <VendorForm />
          </CardContent>
        </Card>
      ) : null}

      {vendors.data.data.length === 0 ? (
        <EmptyState title="No vendors yet">Vendors you add appear here.</EmptyState>
      ) : (
        <Card>
          <CardContent className="pt-6">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Vendor</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Due diligence</TableHead>
                  <TableHead>Agreement on file</TableHead>
                  <TableHead>Next review</TableHead>
                  {mayUpdate ? <TableHead>Change status</TableHead> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {vendors.data.data.map((v) => (
                  <TableRow key={v.id} data-testid={`vendor-${v.id}`}>
                    <TableCell className="font-medium">{v.name}</TableCell>
                    <TableCell>{VENDOR_ROLE_LABEL[v.role] ?? v.role}</TableCell>
                    <TableCell>
                      <Badge variant={v.status === 'ACTIVE' ? 'success' : 'secondary'}>
                        {VENDOR_STATUS_LABEL[v.status] ?? v.status}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {DUE_DILIGENCE_LABEL[v.due_diligence_status] ?? v.due_diligence_status}
                    </TableCell>
                    <TableCell>{v.dpa_on_file ? 'Yes' : 'No'}</TableCell>
                    <TableCell>{formatDate(v.next_review_at)}</TableCell>
                    {mayUpdate ? (
                      <TableCell>
                        <StatusButtons vendorId={v.id} moves={VENDOR_NEXT[v.status] ?? []} />
                      </TableCell>
                    ) : null}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {vendors.data.next_cursor ? (
              <p className="mt-3 text-sm">
                <Link
                  className="underline"
                  href={`/governance/vendors?cursor=${vendors.data.next_cursor}`}
                >
                  Next page
                </Link>
              </p>
            ) : null}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
