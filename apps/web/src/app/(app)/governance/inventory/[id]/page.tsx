import type { Schemas } from '@dpdp/shared-types';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AccessDenied } from '@/components/access-denied';
import { api } from '@/lib/api';
import { listAll, memberLabels } from '@/lib/governance';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { AssetForm } from '../asset-form';

export const metadata: Metadata = { title: 'Data asset' };

export default async function AssetPage({ params }: { params: Promise<{ id: string }> }) {
  const { membership } = await requireWorkspace();
  const { id } = await params;
  const asset = await api<Schemas['DataAsset']>('GET', `/api/v1/data-assets/${id}`);
  if (asset.status === 404) notFound();
  if (!asset.data) return <AccessDenied what="this asset" />;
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
        Back to the inventory
      </Link>
      <Card>
        <CardHeader>
          <CardTitle data-testid="asset-heading">{asset.data.name}</CardTitle>
          <CardDescription>
            {mayUpdate
              ? 'Change any field and save. Retiring an asset keeps its history.'
              : 'Your role can read this asset but not change it.'}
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
              <dt className="font-medium">Description</dt>
              <dd>{asset.data.description ?? '–'}</dd>
              <dt className="font-medium">Safeguards</dt>
              <dd>{asset.data.safeguards ?? '–'}</dd>
            </dl>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
