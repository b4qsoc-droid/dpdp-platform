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
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('consent.webhooks.webhooks') };
}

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
  const t = await getT();
  const { cursor } = await searchParams;
  const { membership } = await requireWorkspace();
  // Cosmetic gate (the API decides): `manage` on consent, i.e. CLIENT_ADMIN and PRIVACY_OFFICER.
  if (!roleMay(membership.role, 'manage', 'consent')) {
    return (
      <div className="grid gap-4">
        <PageHeader title={t('consent.webhooks.webhooks')} />
        <AccessDenied what={t('consent.what.webhooksAccess')} />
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
        <PageHeader title={t('consent.webhooks.webhooks')} />
        <LoadError result={list} what={t('consent.what.webhooks')} />
      </div>
    );
  }
  return (
    <div className="grid gap-6">
      <PageHeader
        title={t('consent.webhooks.webhooks')}
        intro="Send a signed HTTPS call to your server when something happens. Addresses that resolve to private or internal networks are refused."
      />
      <Card>
        <CardHeader>
          <CardTitle>{t('consent.webhooks.addAnEndpoint')}</CardTitle>
        </CardHeader>
        <CardContent>
          <ApiForm
            path="/api/v1/webhooks"
            submit="Create webhook"
            success="Webhook created."
            reveal={[{ key: 'signing_secret', label: t('consent.webhooks.signingSecret') }]}
            testId="create-webhook"
            fields={[
              {
                name: 'url',
                label: t('consent.webhooks.httpsAddress'),
                required: true,
                maxLength: 2048,
              },
              {
                name: 'description',
                label: t('consent.webhooks.descriptionOptional'),
                maxLength: 200,
              },
              {
                name: 'event_types',
                label: t('consent.webhooks.events'),
                type: 'checkboxes',
                options: WEBHOOK_EVENTS.map((e) => ({ value: e, label: e })),
                hint: t('consent.webhooks.chooseAtLeastOne'),
              },
            ]}
          />
        </CardContent>
      </Card>

      {list.data.data.length === 0 ? (
        <EmptyState title={t('consent.webhooks.noWebhooksYet')}>
          {t('consent.webhooks.addAnEndpointAbove')}
        </EmptyState>
      ) : null}

      {list.data.data.map((w) => (
        <Card key={w.id} data-testid={`webhook-${w.description ?? w.url}`}>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2 break-all text-base">
              {w.description ?? w.url}
              <Badge variant={statusVariant(w.status)}>{humanize(w.status)}</Badge>
            </CardTitle>
            <CardDescription className="break-all">
              {t('consent.webhooks.urlConsecutiveFailuresFailedIn', {
                url: w.url,
                consecutive_failures: w.consecutive_failures,
                v: w.previous_secret_valid_until
                  ? ` · old secret also signs until ${formatDateTime(w.previous_secret_valid_until)}`
                  : '',
              })}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            <p className="text-xs text-muted-foreground">{w.event_types.join(', ')}</p>
            <div className="flex flex-wrap items-start gap-3">
              <Link className="text-sm text-primary underline" href={`/consent/webhooks/${w.id}`}>
                {t('consent.webhooks.deliveryLog')}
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
                reveal={[{ key: 'signing_secret', label: t('consent.webhooks.signingSecret') }]}
              />
            </div>
          </CardContent>
        </Card>
      ))}
      <MoreLink href="/consent/webhooks" cursor={list.data.next_cursor} />
    </div>
  );
}
