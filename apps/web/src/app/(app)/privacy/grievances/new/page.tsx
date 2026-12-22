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
  return { title: t('privacy.intake.logGrievance') };
}

const CHANNELS = ['EMAIL', 'PHONE', 'POST', 'IN_PERSON'];
const CATEGORIES = ['NOTICE', 'CONSENT', 'RIGHTS_REQUEST', 'DATA_ACCURACY', 'SECURITY', 'OTHER'];
const opts = (v: string[]) => v.map((value) => ({ value, label: humanize(value) }));

export default async function NewGrievancePage() {
  const t = await getT();
  const { membership } = await requireWorkspace();
  if (!roleMay(membership.role, 'create', 'grievances')) {
    return <AccessDenied what={t('privacy.intake.logGrievance')} />;
  }
  return (
    <div className="grid gap-6">
      <PageHeader
        title={t('privacy.intake.logGrievance')}
        intro={t('privacy.intake.grievanceIntro')}
      >
        <Link href="/privacy/grievances" className="text-sm text-primary underline">
          {t('privacy.intake.backToGrievances')}
        </Link>
      </PageHeader>
      <ApiForm
        path="/api/v1/grievances"
        testId="form-log-grievance"
        submit={t('privacy.intake.logGrievance')}
        redirectTo="/privacy/grievances/{id}"
        keepValues
        errors={{ sla_invalid: t('privacy.intake.slaInvalid') }}
        fields={[
          {
            name: 'channel',
            label: t('privacy.intake.receivedBy'),
            type: 'select',
            options: opts(CHANNELS),
          },
          {
            name: 'category',
            label: t('privacy.intake.category'),
            type: 'select',
            options: opts(CATEGORIES),
          },
          {
            name: 'complainant_email',
            label: t('privacy.intake.complainantEmail'),
            type: 'email',
            maxLength: 254,
            hint: t('privacy.intake.complainantEmailHint'),
          },
          {
            name: 'description',
            label: t('privacy.intake.grievanceDescription'),
            type: 'textarea',
            required: true,
            maxLength: 5000,
          },
        ]}
      />
    </div>
  );
}
