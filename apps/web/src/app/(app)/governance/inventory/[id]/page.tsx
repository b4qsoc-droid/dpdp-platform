import type { Schemas } from '@dpdp/shared-types';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AccessDenied } from '@/components/access-denied';
import { getT } from '@/i18n/server';
import { api } from '@/lib/api';
import { listAll, memberLabels } from '@/lib/governance';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { AssetForm } from '../asset-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('governance.meta.asset') };
}

export default async function AssetPage({ params }: { params: Promise<{ id: string }> }) {
  const { membership } = await requireWorkspace();
  const t = await getT();
  const { id } = await params;
  const asset = await api<Schemas['DataAsset']>('GET', `/api/v1/data-assets/${id}`);
  if (asset.status === 404) notFound();
  if (!asset.data) return <AccessDenied what={t('governance.inventory.thisAsset')} />;
  const mayUpdate = roleMay(membership.role, 'update', 'ropa');
  const [categories, vendors, owners] = mayUpdate
    ? await Promise.all([
        listAll<Schemas['Classification']>('/api/v1/classifications'),
        listAll<Schemas['Vendor']>('/api/v1/vendors'),
        memberLabels(),
      ])
    : [[], [], new Map<string, string>()];
  return (
    <div className="grid gap-4">
      <Link href="/governance/inventory" className="text-sm text-primary underline">
        {t('governance.inventory.back')}
      </Link>
      <Card>
        <CardHeader>
          <CardTitle data-testid="asset-heading">{asset.data.name}</CardTitle>
          <CardDescription>
            {mayUpdate
              ? t('governance.inventory.editHint')
              : t('governance.inventory.assetReadOnly')}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {mayUpdate ? (
            <AssetForm
              asset={asset.data}
              categories={categories.map((c) => ({ id: c.id, label: c.name }))}
              vendors={vendors.map((v) => ({ id: v.id, label: v.name }))}
              owners={[...owners].map(([uid, label]) => ({ id: uid, label }))}
            />
          ) : (
            <dl className="grid gap-2 text-sm">
              <dt className="font-medium">{t('governance.asset.description')}</dt>
              <dd>{asset.data.description ?? '–'}</dd>
              <dt className="font-medium">{t('governance.asset.safeguards')}</dt>
              <dd>{asset.data.safeguards ?? '–'}</dd>
            </dl>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
