import { Card, CardContent } from '@dpdp/ui';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { ROLE_LABELS } from '@/lib/format';
import { homePath, requireMe } from '@/lib/session';
import { SelectWorkspaceButton } from './select-button';

export const metadata: Metadata = { title: 'Choose a workspace' };

export default async function WorkspacesPage() {
  const me = await requireMe();
  if (me.memberships.length === 0) redirect(await homePath(me));
  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-xl font-semibold">Choose a workspace</h1>
        <p className="text-sm text-muted-foreground">You belong to more than one workspace.</p>
      </div>
      <ul className="grid gap-2">
        {me.memberships.map((m) => (
          <li key={m.membership_id}>
            <Card>
              <CardContent className="flex items-center justify-between gap-3 p-4">
                <div>
                  <p className="font-medium">{m.tenant_name}</p>
                  <p className="text-xs text-muted-foreground">{ROLE_LABELS[m.role] ?? m.role}</p>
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
