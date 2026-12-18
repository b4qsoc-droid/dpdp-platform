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
import { ASSET_TYPE_LABEL, cursorParam, listAll, memberLabels } from '@/lib/governance';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { AssetForm } from './asset-form';
import { ImportPanel } from './import-panel';

export const metadata: Metadata = { title: 'Data inventory' };

const PAGE = 25;
const IMPORT_COLUMNS = [
  'name',
  'asset_type',
  'description',
  'source',
  'department',
  'owner_email',
  'category',
  'hosting_vendor',
  'storage_location',
  'hosting_country_code',
  'safeguards',
  'data_elements',
] as const;

export default async function InventoryPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const { membership } = await requireWorkspace();
  const cursor = cursorParam((await searchParams).cursor);
  const assets = await api<Schemas['DataAssetPage']>(
    'GET',
    `/api/v1/data-assets?limit=${PAGE}${cursor ? `&cursor=${cursor}` : ''}`,
  );
  if (!assets.data) return <AccessDenied what="the data inventory" />;
  const mayCreate = roleMay(membership.role, 'create', 'ropa');
  const [categories, vendors, owners] = mayCreate
    ? await Promise.all([
        listAll<Schemas['Classification']>('/api/v1/classifications'),
        listAll<Schemas['Vendor']>('/api/v1/vendors'),
        memberLabels(),
      ])
    : [[], [], new Map<string, string>()];
  const list = assets.data.data;
  const mayUpdate = roleMay(membership.role, 'update', 'ropa');

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Data inventory</h1>
        <p className="text-sm text-muted-foreground">
          The systems, files and services that hold personal data. The record of processing
          activities builds on this list.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>
            {list.length} asset{list.length === 1 ? '' : 's'} on this page
          </CardTitle>
        </CardHeader>
        <CardContent>
          {list.length === 0 ? (
            <EmptyState title={cursor ? 'No more assets' : 'No assets recorded yet'}>
              {cursor
                ? null
                : mayCreate
                  ? 'Add an asset below, or import a CSV file.'
                  : 'Nothing has been recorded in this workspace yet.'}
            </EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Source</TableHead>
                  <TableHead>Location</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Updated</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody data-testid="asset-rows">
                {list.map((a) => (
                  <TableRow key={a.id}>
                    <TableCell>
                      <Link
                        className="font-medium text-primary underline"
                        href={`/governance/inventory/${a.id}`}
                      >
                        {a.name}
                      </Link>
                    </TableCell>
                    <TableCell>{ASSET_TYPE_LABEL[a.asset_type]}</TableCell>
                    <TableCell>{a.source ?? '–'}</TableCell>
                    <TableCell>
                      {[a.storage_location, a.hosting_country_code].filter(Boolean).join(', ') ||
                        '–'}
                    </TableCell>
                    <TableCell>
                      <Badge variant={a.status === 'ACTIVE' ? 'secondary' : 'outline'}>
                        {a.status === 'ACTIVE' ? 'Active' : 'Retired'}
                      </Badge>
                    </TableCell>
                    <TableCell>{formatDate(a.updated_at)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <nav aria-label="Pages" className="mt-3 flex gap-4 text-sm">
            {cursor ? (
              <Link className="text-primary underline" href="/governance/inventory">
                First page
              </Link>
            ) : null}
            {assets.data.next_cursor ? (
              <Link
                className="text-primary underline"
                href={`/governance/inventory?cursor=${assets.data.next_cursor}`}
                data-testid="next-page"
              >
                Next page
              </Link>
            ) : null}
          </nav>
        </CardContent>
      </Card>

      {mayCreate ? (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Add an asset</CardTitle>
              <CardDescription>
                One system, file store, device or paper record at a time.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <AssetForm
                categories={categories.map((c) => ({ id: c.id, label: c.name }))}
                vendors={vendors.map((v) => ({ id: v.id, label: v.name }))}
                owners={[...owners].map(([id, label]) => ({ id, label }))}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Import from CSV</CardTitle>
              <CardDescription>
                Many assets at once. All rows are checked before anything is stored.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ImportPanel columns={IMPORT_COLUMNS} />
            </CardContent>
          </Card>
        </>
      ) : mayUpdate ? null : (
        <p className="text-sm text-muted-foreground">
          Your role can read the inventory but not change it.
        </p>
      )}
    </div>
  );
}
