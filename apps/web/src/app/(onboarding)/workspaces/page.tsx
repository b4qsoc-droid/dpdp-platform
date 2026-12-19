import { Card, CardContent } from '@dpdp/ui';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { roleLabel } from '@/lib/format';
import { homePath, requireMe } from '@/lib/session';
import { SelectWorkspaceButton } from './select-button';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.chooseAWorkspace') };
}

export default async function WorkspacesPage() {
  const me = await requireMe();
  if (me.memberships.length === 0) redirect(await homePath(me));
  const t = await getT();
  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-xl font-semibold">{t('workspaces.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('workspaces.intro')}</p>
      </div>
      <ul className="grid gap-2">
        {me.memberships.map((m) => (
          <li key={m.membership_id}>
            <Card>
              <CardContent className="flex items-center justify-between gap-3 p-4">
                <div>
                  <p className="font-medium">{m.tenant_name}</p>
                  <p className="text-xs text-muted-foreground">{roleLabel(t, m.role)}</p>
                </div>
                <SelectWorkspaceButton tenantId={m.tenant_id} />
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>
    </div>
  );
}
