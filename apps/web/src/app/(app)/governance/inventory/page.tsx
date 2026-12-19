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
import { ASSET_TYPE_LABEL_KEY, cursorParam, listAll, memberLabels } from '@/lib/governance';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { AssetForm } from './asset-form';
import { ImportPanel } from './import-panel';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('governance.meta.inventory') };
}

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
  const t = await getT();
  const cursor = cursorParam((await searchParams).cursor);
  const assets = await api<Schemas['DataAssetPage']>(
    'GET',
    `/api/v1/data-assets?limit=${PAGE}${cursor ? `&cursor=${cursor}` : ''}`,
  );
  if (!assets.data) return <AccessDenied what={t('governance.inventory.theInventory')} />;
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
        <h1 className="text-2xl font-semibold">{t('governance.tabs.inventory')}</h1>
        <p className="text-sm text-muted-foreground">{t('governance.inventory.intro')}</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t.plural('governance.inventory.onThisPage', list.length)}</CardTitle>
        </CardHeader>
        <CardContent>
          {list.length === 0 ? (
            <EmptyState
              title={cursor ? t('governance.inventory.noMore') : t('governance.inventory.noneYet')}
            >
              {cursor
                ? null
                : mayCreate
                  ? t('governance.inventory.emptyMay')
                  : t('governance.inventory.emptyMayNot')}
            </EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('governance.inventory.colName')}</TableHead>
                  <TableHead>{t('governance.inventory.colType')}</TableHead>
                  <TableHead>{t('governance.inventory.colSource')}</TableHead>
                  <TableHead>{t('governance.inventory.colLocation')}</TableHead>
                  <TableHead>{t('governance.inventory.colStatus')}</TableHead>
                  <TableHead>{t('governance.inventory.colUpdated')}</TableHead>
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
                    <TableCell>{t(ASSET_TYPE_LABEL_KEY[a.asset_type])}</TableCell>
                    <TableCell>{a.source ?? '–'}</TableCell>
                    <TableCell>
                      {[a.storage_location, a.hosting_country_code].filter(Boolean).join(', ') ||
                        '–'}
                    </TableCell>
                    <TableCell>
                      <Badge variant={a.status === 'ACTIVE' ? 'secondary' : 'outline'}>
                        {a.status === 'ACTIVE'
                          ? t('governance.asset.active')
                          : t('governance.asset.retired')}
                      </Badge>
                    </TableCell>
                    <TableCell>{formatDate(a.updated_at)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <nav aria-label={t('governance.pages')} className="mt-3 flex gap-4 text-sm">
            {cursor ? (
              <Link className="text-primary underline" href="/governance/inventory">
                {t('governance.firstPage')}
              </Link>
            ) : null}
            {assets.data.next_cursor ? (
              <Link
                className="text-primary underline"
                href={`/governance/inventory?cursor=${assets.data.next_cursor}`}
                data-testid="next-page"
              >
                {t('governance.nextPage')}
              </Link>
            ) : null}
          </nav>
        </CardContent>
      </Card>

      {mayCreate ? (
        <>
          <Card>
            <CardHeader>
              <CardTitle>{t('governance.inventory.addTitle')}</CardTitle>
              <CardDescription>{t('governance.inventory.addHint')}</CardDescription>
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
              <CardTitle>{t('governance.inventory.importTitle')}</CardTitle>
              <CardDescription>{t('governance.inventory.importHint')}</CardDescription>
            </CardHeader>
            <CardContent>
              <ImportPanel columns={IMPORT_COLUMNS} />
            </CardContent>
          </Card>
        </>
      ) : mayUpdate ? null : (
        <p className="text-sm text-muted-foreground">{t('governance.inventory.readOnly')}</p>
      )}
    </div>
  );
}
