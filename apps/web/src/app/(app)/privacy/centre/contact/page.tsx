import type { Schemas } from '@dpdp/shared-types';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { AccessDenied } from '@/components/access-denied';
import { ApiForm } from '@/components/consent/api-controls';
import { LoadError, PageHeader } from '@/components/consent/page-bits';
import { api } from '@/lib/api';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('privacy.contact.title') };
}

export default async function PrivacyContactSettingsPage() {
  const t = await getT();
  const { membership } = await requireWorkspace();
  if (!roleMay(membership.role, 'manage', 'consent')) {
    return (
      <div className="grid gap-4">
        <PageHeader title={t('privacy.contact.title')} />
        <AccessDenied what={t('privacy.contact.subject')} />
      </div>
    );
  }
  const res = await api<Schemas['PrivacyCentreContactSettings']>(
    'GET',
    '/api/v1/privacy-centre/settings',
  );
  if (!res.data) {
    return (
      <div className="grid gap-4">
        <PageHeader title={t('privacy.contact.title')} />
        <LoadError result={res} what={t('privacy.contact.subject')} />
      </div>
    );
  }
  const s = res.data;
  return (
    <div className="grid gap-6">
      <PageHeader title={t('privacy.contact.title')} intro={t('privacy.contact.intro')}>
        <Link className="text-sm text-primary underline" href="/privacy/centre">
          {t('privacy.contact.backToCentre')}
        </Link>
      </PageHeader>
      <Card>
        <CardHeader>
          <CardTitle>{t('privacy.contact.cardTitle')}</CardTitle>
          <CardDescription>{t('privacy.contact.cardNote')}</CardDescription>
        </CardHeader>
        <CardContent>
          <ApiForm
            method="PUT"
            path="/api/v1/privacy-centre/settings"
            submit={t('privacy.contact.save')}
            success={t('privacy.contact.saved')}
            keepValues
            testId="contact-settings"
            fields={[
              {
                name: 'privacy_contact.name',
                label: t('privacy.contact.contactName'),
                nullable: true,
                maxLength: 120,
                defaultValue: s.privacy_contact.name ?? '',
              },
              {
                name: 'privacy_contact.email',
                label: t('privacy.contact.contactEmail'),
                type: 'email',
                nullable: true,
                maxLength: 254,
                defaultValue: s.privacy_contact.email ?? '',
              },
              {
                name: 'privacy_contact.postal_address',
                label: t('privacy.contact.postalAddress'),
                type: 'textarea',
                nullable: true,
                maxLength: 500,
                defaultValue: s.privacy_contact.postal_address ?? '',
              },
              {
                name: 'grievance_officer.name',
                label: t('privacy.contact.officerName'),
                nullable: true,
                maxLength: 120,
                defaultValue: s.grievance_officer.name ?? '',
              },
              {
                name: 'grievance_officer.email',
                label: t('privacy.contact.officerEmail'),
                type: 'email',
                nullable: true,
                maxLength: 254,
                defaultValue: s.grievance_officer.email ?? '',
                hint: t('privacy.contact.officerHint'),
              },
              {
                name: 'rights_response_days',
                label: t('privacy.contact.rightsDays'),
                type: 'number',
                nullable: true,
                defaultValue: s.rights_response_days === null ? '' : String(s.rights_response_days),
                hint: t('privacy.contact.rightsDaysHint'),
              },
            ]}
          />
        </CardContent>
      </Card>
    </div>
  );
}
