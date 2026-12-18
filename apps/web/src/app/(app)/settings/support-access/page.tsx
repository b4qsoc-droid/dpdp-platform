import type { Schemas } from '@dpdp/shared-types';
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
} from '@dpdp/ui';
import type { Metadata } from 'next';
import { AccessDenied } from '@/components/access-denied';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { GrantActions } from './grant-actions';

export const metadata: Metadata = { title: 'Support access' };

export default async function SupportAccessPage() {
  const { membership } = await requireWorkspace();
  const result = await api<Schemas['SupportAccessGrantPage']>(
    'GET',
    '/api/v1/tenant/support-access?limit=50',
  );
  const mayDecide = roleMay(membership.role, 'manage', 'tenant_admin');
  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Support access</h1>
        <p className="text-sm text-muted-foreground">
          Platform support can only enter this workspace after a client admin approves a
          time-limited request. Approving is optional and can be revoked at any time.
        </p>
      </div>
      {!result.data ? (
        <AccessDenied what="support access requests" />
      ) : result.data.data.length === 0 ? (
        <EmptyState title="No support access requests">
          Requests from platform support appear here and in your notifications.
        </EmptyState>
      ) : (
        <ul className="grid gap-3" data-testid="grants">
          {result.data.data.map((g) => (
            <li key={g.id}>
              <Card>
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle>Request from {formatDateTime(g.requested_at)}</CardTitle>
                    <Badge variant={g.status === 'APPROVED' ? 'success' : 'secondary'}>
                      {g.status}
                    </Badge>
                  </div>
                  <CardDescription>
                    Asked for {g.requested_duration_minutes} minutes. Reason given: {g.reason}
                  </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-2 text-sm">
                  {g.status === 'APPROVED' ? (
                    <p>
                      Window: {formatDateTime(g.starts_at)} to {formatDateTime(g.expires_at)}
                      {g.allow_write ? ' (may also create and update)' : ' (read-only)'}
                    </p>
                  ) : null}
                  {mayDecide ? <GrantActions id={g.id} status={g.status} /> : null}
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
