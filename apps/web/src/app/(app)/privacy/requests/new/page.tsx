import type { Metadata } from 'next';
import Link from 'next/link';
import { AccessDenied } from '@/components/access-denied';
import { ApiForm } from '@/components/consent/api-controls';
import { PageHeader } from '@/components/consent/page-bits';
import { humanize } from '@/lib/labels';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('privacy.intake.logRequest') };
}

const TYPES = ['ACCESS', 'CORRECTION', 'COMPLETION', 'UPDATING', 'ERASURE', 'NOMINATION'];
const CHANNELS = ['EMAIL', 'PHONE', 'POST', 'IN_PERSON'];
const opts = (v: string[]) => v.map((value) => ({ value, label: humanize(value) }));

export default async function NewRequestPage() {
  const t = await getT();
  const { membership } = await requireWorkspace();
  if (!roleMay(membership.role, 'create', 'privacy_requests')) {
    return <AccessDenied what={t('privacy.intake.logRequest')} />;
  }
  return (
    <div className="grid gap-6">
      <PageHeader title={t('privacy.intake.logRequest')} intro={t('privacy.intake.requestIntro')}>
        <Link href="/privacy/requests" className="text-sm text-primary underline">
          {t('privacy.requests.backToRequests')}
        </Link>
      </PageHeader>
      <ApiForm
        path="/api/v1/privacy-requests"
        testId="form-log-request"
        submit={t('privacy.intake.logRequest')}
        redirectTo="/privacy/requests/{id}"
        keepValues
        fields={[
          { name: 'type', label: t('privacy.requests.type'), type: 'select', options: opts(TYPES) },
          {
            name: 'channel',
            label: t('privacy.intake.receivedBy'),
            type: 'select',
            options: opts(CHANNELS),
          },
          {
            name: 'requester_name',
            label: t('privacy.intake.requesterName'),
            required: true,
            maxLength: 200,
          },
          {
            name: 'requester_email',
            label: t('privacy.intake.requesterEmail'),
            type: 'email',
            maxLength: 254,
            hint: t('privacy.intake.contactHint'),
          },
          { name: 'requester_phone', label: t('privacy.intake.requesterPhone'), maxLength: 32 },
          {
            name: 'details',
            label: t('privacy.intake.whatTheyAsked'),
            type: 'textarea',
            maxLength: 5000,
            hint: t('privacy.intake.detailsHint'),
          },
        ]}
        errors={{ validation_failed: t('privacy.intake.contactMissing') }}
      />
      <p className="text-xs text-muted-foreground">{t('privacy.intake.nextStep')}</p>
    </div>
  );
}
