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
import { getT } from '@/i18n/server';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import {
  DUE_DILIGENCE_LABEL_KEY,
  VENDOR_NEXT,
  VENDOR_ROLE_LABEL_KEY,
  VENDOR_STATUS_LABEL_KEY,
  cursorParam,
  labelOf,
} from '@/lib/governance';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { StatusButtons } from './status-buttons';
import { VendorForm } from './vendor-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('governance.meta.vendors') };
}

const PAGE = 25;

export default async function VendorsPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const { membership } = await requireWorkspace();
  const t = await getT();
  const cursor = cursorParam((await searchParams).cursor);
  const vendors = await api<Schemas['VendorPage']>(
    'GET',
    `/api/v1/vendors?limit=${PAGE}${cursor ? `&cursor=${cursor}` : ''}`,
  );
  if (!vendors.data) return <AccessDenied what={t('governance.vendors.theVendors')} />;
  const mayCreate = roleMay(membership.role, 'create', 'vendors');
  const mayUpdate = roleMay(membership.role, 'update', 'vendors');

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('governance.vendors.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('governance.vendors.intro')}</p>
      </div>

      {mayCreate ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('governance.vendors.newVendor')}</CardTitle>
            <CardDescription>{t('governance.vendors.newVendorHelp')}</CardDescription>
          </CardHeader>
          <CardContent>
            <VendorForm />
          </CardContent>
        </Card>
      ) : null}

      {vendors.data.data.length === 0 ? (
        <EmptyState title={t('governance.vendors.emptyTitle')}>
          {t('governance.vendors.emptyBody')}
        </EmptyState>
      ) : (
        <Card>
          <CardContent className="pt-6">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('governance.vendors.col.vendor')}</TableHead>
                  <TableHead>{t('governance.vendors.col.role')}</TableHead>
                  <TableHead>{t('governance.vendors.col.status')}</TableHead>
                  <TableHead>{t('governance.vendors.col.dueDiligence')}</TableHead>
                  <TableHead>{t('governance.vendors.col.agreement')}</TableHead>
                  <TableHead>{t('governance.vendors.col.nextReview')}</TableHead>
                  {mayUpdate ? <TableHead>{t('governance.vendors.col.change')}</TableHead> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {vendors.data.data.map((v) => (
                  <TableRow key={v.id} data-testid={`vendor-${v.id}`}>
                    <TableCell className="font-medium">{v.name}</TableCell>
                    <TableCell>{labelOf(t, VENDOR_ROLE_LABEL_KEY, v.role)}</TableCell>
                    <TableCell>
                      <Badge variant={v.status === 'ACTIVE' ? 'success' : 'secondary'}>
                        {labelOf(t, VENDOR_STATUS_LABEL_KEY, v.status)}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {labelOf(t, DUE_DILIGENCE_LABEL_KEY, v.due_diligence_status)}
                    </TableCell>
                    <TableCell>{v.dpa_on_file ? t('common.yes') : t('common.no')}</TableCell>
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
                  {t('governance.nextPage')}
                </Link>
              </p>
            ) : null}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
