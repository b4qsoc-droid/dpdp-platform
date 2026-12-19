import type { Schemas } from '@dpdp/shared-types';
import {
  Badge,
  Card,
  CardContent,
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
import { notFound } from 'next/navigation';
import { AccessDenied } from '@/components/access-denied';
import { ActionButton } from '@/components/consent/api-controls';
import { LoadError, MoreLink, PageHeader } from '@/components/consent/page-bits';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { humanize, statusVariant } from '@/lib/labels';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';

export const metadata: Metadata = { title: 'Webhook deliveries' };

export default async function WebhookDeliveriesPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ cursor?: string }>;
}) {
  const { id } = await params;
  const { cursor } = await searchParams;
  const { membership } = await requireWorkspace();
  if (!roleMay(membership.role, 'manage', 'tenant_admin')) {
    return (
      <div className="grid gap-4">
        <PageHeader title="Webhook deliveries" />
        <AccessDenied what="webhooks" />
      </div>
    );
  }
  const safe = encodeURIComponent(id);
  const [hook, deliveries] = await Promise.all([
    api<Schemas['Webhook']>('GET', `/api/v1/webhooks/${safe}`),
    api<Schemas['WebhookDeliveryList']>(
      'GET',
      `/api/v1/webhooks/${safe}/deliveries?limit=25${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
    ),
  ]);
  if (hook.status === 404) notFound();
  if (!hook.data || !deliveries.data) {
    return <LoadError result={hook.data ? deliveries : hook} what="The delivery log" />;
  }
  return (
    <div className="grid gap-6">
      <PageHeader title="Delivery log">
        <Link href="/consent/webhooks" className="text-sm text-primary underline">
          Back to webhooks
        </Link>
      </PageHeader>
      <p className="break-all text-sm text-muted-foreground">{hook.data.url}</p>
      <Card>
        <CardHeader>
          <CardTitle>Deliveries</CardTitle>
        </CardHeader>
        <CardContent>
          {deliveries.data.data.length === 0 ? (
            <EmptyState title="Nothing delivered yet">
              {'Send a test from the webhook list, or wait for an event.'}
            </EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Event</TableHead>
                  <TableHead>Attempt</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Response</TableHead>
                  <TableHead>When</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody data-testid="delivery-rows">
                {deliveries.data.data.map((d) => (
                  <TableRow key={d.id}>
                    <TableCell>
                      {d.event_type}
                      <div className="break-all text-xs text-muted-foreground">{d.event_id}</div>
                    </TableCell>
                    <TableCell>{d.attempt}</TableCell>
                    <TableCell>
                      <Badge variant={statusVariant(d.status)}>{humanize(d.status)}</Badge>
                      {d.error ? <div className="text-xs">{d.error}</div> : null}
                    </TableCell>
                    <TableCell className="text-xs">
                      {d.response_status ?? '–'}
                      {d.duration_ms != null ? ` · ${d.duration_ms} ms` : ''}
                    </TableCell>
                    <TableCell className="text-xs">
                      {formatDateTime(d.delivered_at ?? d.next_attempt_at ?? d.created_at)}
                    </TableCell>
                    <TableCell>
                      {d.status !== 'PENDING' && d.status !== 'RETRYING' ? (
                        <ActionButton
                          path={`/api/v1/webhooks/deliveries/${d.id}/redeliver`}
                          submit="Redeliver"
                          variant="outline"
                          success="Queued again."
                        />
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <MoreLink href={`/consent/webhooks/${id}`} cursor={deliveries.data.next_cursor} />
    </div>
  );
}
