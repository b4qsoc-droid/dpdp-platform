import type { Schemas } from '@dpdp/shared-types';
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@dpdp/ui';
import type { Metadata } from 'next';
import { AccessDenied } from '@/components/access-denied';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { requireWorkspace } from '@/lib/session';

export const metadata: Metadata = { title: 'Plan' };

export default async function SubscriptionPage() {
  await requireWorkspace();
  const result = await api<Schemas['TenantSubscription']>('GET', '/api/v1/tenant/subscription');
  const sub = result.data;
  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Plan</h1>
        <p className="text-sm text-muted-foreground">
          Plans are activated by platform operations. Online payment is not built yet.
        </p>
      </div>
      {!sub ? (
        <AccessDenied what="the plan details" />
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardDescription>Current plan</CardDescription>
              <CardTitle>{sub.plan?.name ?? 'No plan'}</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-1 text-sm">
              <p>
                Status: <Badge variant={sub.writable ? 'success' : 'warning'}>{sub.status}</Badge>
              </p>
              <p>Started: {formatDate(sub.starts_at)}</p>
              {sub.trial_ends_at ? <p>Trial ends: {formatDate(sub.trial_ends_at)}</p> : null}
              {sub.current_period_end ? (
                <p>Paid until: {formatDate(sub.current_period_end)}</p>
              ) : null}
              {!sub.writable ? (
                <p className="text-muted-foreground">
                  Existing data stays readable; changes are paused until the plan is renewed.
                </p>
              ) : null}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Usage</CardTitle>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Metric</TableHead>
                    <TableHead>Used</TableHead>
                    <TableHead>Limit</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sub.usage.map((u) => (
                    <TableRow key={u.metric}>
                      <TableCell>
                        {u.metric === 'users'
                          ? 'Users (members + pending invitations)'
                          : 'Applications'}
                      </TableCell>
                      <TableCell>{u.used}</TableCell>
                      <TableCell>{u.limit}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Included modules</CardTitle>
              <CardDescription>
                What the plan allows. The screens for these modules are not built yet.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Feature</TableHead>
                    <TableHead>Included</TableHead>
                    <TableHead>Source</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sub.entitlements
                    .filter((e) => e.feature_key.startsWith('module.'))
                    .map((e) => (
                      <TableRow key={e.feature_key}>
                        <TableCell>{e.feature_key.replace('module.', '')}</TableCell>
                        <TableCell>{e.enabled ? 'Yes' : 'No'}</TableCell>
                        <TableCell>{e.source}</TableCell>
                      </TableRow>
                    ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
