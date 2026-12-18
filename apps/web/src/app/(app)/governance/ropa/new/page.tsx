import type { Schemas } from '@dpdp/shared-types';
import { Alert, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { AccessDenied } from '@/components/access-denied';
import { listAll } from '@/lib/governance';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { RopaBuilder } from './ropa-builder';

export const metadata: Metadata = { title: 'New RoPA record' };

export default async function NewRopaPage() {
  const { membership } = await requireWorkspace();
  if (!roleMay(membership.role, 'create', 'ropa')) {
    return <AccessDenied what="creating RoPA records" />;
  }
  const [assets, recipients, rules] = await Promise.all([
    listAll<Schemas['DataAsset']>('/api/v1/data-assets?status=ACTIVE'),
    listAll<Schemas['Recipient']>('/api/v1/recipients'),
    listAll<Schemas['RetentionRule']>('/api/v1/retention'),
  ]);
  return (
    <div className="grid gap-4">
      <Link href="/governance/ropa" className="text-sm text-primary underline">
        Back to the register
      </Link>
      <Card>
        <CardHeader>
          <CardTitle>New RoPA record</CardTitle>
          <CardDescription>
            A record needs a lawful ground, a purpose and at least one system from the data
            inventory.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {assets.length === 0 ? (
            <Alert variant="warning" data-testid="no-assets">
              The data inventory has no active assets yet. Add the systems that hold the data first.{' '}
              <Link className="underline" href="/governance/inventory">
                Open the inventory
              </Link>
            </Alert>
          ) : null}
          <RopaBuilder
            assets={assets.map((a) => ({ id: a.id, label: a.name }))}
            recipients={recipients.map((r) => ({
              id: r.id,
              label: `${r.name} (${r.recipient_type.replaceAll('_', ' ').toLowerCase()}${r.country_code ? `, ${r.country_code}` : ''})`,
            }))}
            rules={rules.filter((r) => r.is_active).map((r) => ({ id: r.id, label: r.name }))}
          />
        </CardContent>
      </Card>
    </div>
  );
}
