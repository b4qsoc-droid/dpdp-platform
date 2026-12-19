import type { Schemas } from '@dpdp/shared-types';
import { Alert, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { AccessDenied } from '@/components/access-denied';
import { getT } from '@/i18n/server';
import { RECIPIENT_TYPE_LABEL_KEY, labelOf } from '@/lib/governance-labels';
import { listAll } from '@/lib/governance';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { RopaBuilder } from './ropa-builder';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('governance.meta.ropaNew') };
}

export default async function NewRopaPage() {
  const { membership } = await requireWorkspace();
  const t = await getT();
  if (!roleMay(membership.role, 'create', 'ropa')) {
    return <AccessDenied what={t('governance.ropa.creating')} />;
  }
  const [assets, recipients, rules] = await Promise.all([
    listAll<Schemas['DataAsset']>('/api/v1/data-assets?status=ACTIVE'),
    listAll<Schemas['Recipient']>('/api/v1/recipients'),
    listAll<Schemas['RetentionRule']>('/api/v1/retention'),
  ]);
  return (
    <div className="grid gap-4">
      <Link href="/governance/ropa" className="text-sm text-primary underline">
        {t('governance.ropa.back')}
      </Link>
      <Card>
        <CardHeader>
          <CardTitle>{t('governance.meta.ropaNew')}</CardTitle>
          <CardDescription>{t('governance.ropa.newHint')}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {assets.length === 0 ? (
            <Alert variant="warning" data-testid="no-assets">
              {t('governance.ropa.noAssets')}{' '}
              <Link className="underline" href="/governance/inventory">
                {t('governance.ropa.openInventory')}
              </Link>
            </Alert>
          ) : null}
          <RopaBuilder
            assets={assets.map((a) => ({ id: a.id, label: a.name }))}
            recipients={recipients.map((r) => ({
              id: r.id,
              label: `${r.name} (${labelOf(t, RECIPIENT_TYPE_LABEL_KEY, r.recipient_type).toLocaleLowerCase()}${r.country_code ? `, ${r.country_code}` : ''})`,
            }))}
            rules={rules.filter((r) => r.is_active).map((r) => ({ id: r.id, label: r.name }))}
          />
        </CardContent>
      </Card>
    </div>
  );
}
