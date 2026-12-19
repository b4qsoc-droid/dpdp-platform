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
import Link from 'next/link';
import { AccessDenied } from '@/components/access-denied';
import { ActionButton, ApiForm } from '@/components/consent/api-controls';
import { LoadError, MoreLink, PageHeader } from '@/components/consent/page-bits';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { humanize, statusVariant } from '@/lib/labels';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';

export const metadata: Metadata = { title: 'Webhooks' };

const WEBHOOK_EVENTS: Schemas['WebhookEventType'][] = [
  'consent.granted',
  'consent.declined',
  'consent.withdrawn',
  'notice.published',
  'privacy_request.created',
  'privacy_request.status_changed',
  'grievance.created',
  'grievance.status_changed',
];

export default async function WebhooksPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const { cursor } = await searchParams;
  const { membership } = await requireWorkspace();
  if (!roleMay(membership.role, 'manage', 'tenant_admin')) {
    return (
      <div className="grid gap-4">
        <PageHeader title="Webhooks" />
        <AccessDenied what="webhooks" />
      </div>
    );
  }
  const list = await api<Schemas['WebhookPage']>(
    'GET',
    `/api/v1/webhooks?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
  );
  if (!list.data) {
    return (
      <div className="grid gap-4">
        <PageHeader title="Webhooks" />
        <LoadError result={list} what="Webhooks" />
      </div>
    );
  }
  return (
    <div className="grid gap-6">
      <PageHeader
        title="Webhooks"
        intro="Send a signed HTTPS call to your server when something happens. Addresses that resolve to private or internal networks are refused."
      />
      <Card>
        <CardHeader>
          <CardTitle>Add an endpoint</CardTitle>
        </CardHeader>
        <CardContent>
          <ApiForm
            path="/api/v1/webhooks"
            submit="Create webhook"
            success="Webhook created."
            reveal={[{ key: 'signing_secret', label: 'Signing secret' }]}
            testId="create-webhook"
            fields={[
              { name: 'url', label: 'HTTPS address', required: true, maxLength: 2048 },
              { name: 'description', label: 'Description (optional)', maxLength: 200 },
              {
                name: 'event_types',
                label: 'Events',
                type: 'checkboxes',
                options: WEBHOOK_EVENTS.map((e) => ({ value: e, label: e })),
                hint: 'Choose at least one.',
              },
            ]}
          />
        </CardContent>
      </Card>

      {list.data.data.length === 0 ? (
        <EmptyState title="No webhooks yet">{'Add an endpoint above.'}</EmptyState>
      ) : null}

      {list.data.data.map((w) => (
        <Card key={w.id} data-testid={`webhook-${w.description ?? w.url}`}>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2 break-all text-base">
              {w.description ?? w.url}
              <Badge variant={statusVariant(w.status)}>{humanize(w.status)}</Badge>
            </CardTitle>
            <CardDescription className="break-all">
              {w.url} · {w.consecutive_failures} failed in a row
              {w.previous_secret_valid_until
                ? ` · old secret also signs until ${formatDateTime(w.previous_secret_valid_until)}`
                : ''}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            <p className="text-xs text-muted-foreground">{w.event_types.join(', ')}</p>
            <div className="flex flex-wrap items-start gap-3">
              <Link className="text-sm text-primary underline" href={`/consent/webhooks/${w.id}`}>
                Delivery log
              </Link>
              {w.status === 'ACTIVE' ? (
                <>
                  <ActionButton
                    path={`/api/v1/webhooks/${w.id}/test`}
                    submit="Send test"
                    variant="outline"
                    success="Test event queued. Check the delivery log."
                  />
                  <ActionButton
                    path={`/api/v1/webhooks/${w.id}`}
                    method="PATCH"
                    fixed={{ status: 'DISABLED' }}
                    submit="Disable"
                    variant="outline"
                    confirm="Disable? No events are sent until you enable it again."
                    success="Disabled."
                  />
                </>
              ) : (
                <ActionButton
                  path={`/api/v1/webhooks/${w.id}`}
                  method="PATCH"
                  fixed={{ status: 'ACTIVE' }}
                  submit="Enable"
                  variant="outline"
                  success="Enabled."
                />
              )}
              <ActionButton
                path={`/api/v1/webhooks/${w.id}/rotate-secret`}
                submit="Rotate secret"
                variant="outline"
                confirm="Create a new secret? The old one keeps signing for 24 hours."
                success="Secret rotated."
                reveal={[{ key: 'signing_secret', label: 'Signing secret' }]}
              />
            </div>
          </CardContent>
        </Card>
      ))}
      <MoreLink href="/consent/webhooks" cursor={list.data.next_cursor} />
    </div>
  );
}
