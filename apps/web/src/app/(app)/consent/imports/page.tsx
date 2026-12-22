import type { Schemas } from '@dpdp/shared-types';
import { Card, CardContent, CardHeader, CardTitle } from '@dpdp/ui';
import type { Metadata } from 'next';
import { AccessDenied } from '@/components/access-denied';
import { ApiForm } from '@/components/consent/api-controls';
import { CsvFileLoader } from '@/components/consent/csv-file-loader';
import { PageHeader } from '@/components/consent/page-bits';
import { api } from '@/lib/api';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('consent.imports.title') };
}

/** The CSV header is data, not UI text. */
const HEADER = 'subject_ref,ref_type,purpose_key,purpose_version,decision,occurred_at';
const EXAMPLE = `${HEADER}\nlegacy-0001,CLIENT_REF,marketing_email,1,GRANTED,2025-06-01T10:00:00Z`;

export default async function ImportsPage() {
  const t = await getT();
  const { membership } = await requireWorkspace();
  if (!roleMay(membership.role, 'create', 'consent')) {
    return (
      <div className="grid gap-4">
        <PageHeader title={t('consent.imports.title')} />
        <AccessDenied what={t('consent.imports.title')} />
      </div>
    );
  }
  // The application list needs the application-admin grant; without it the import is simply not tied to one.
  const apps = await api<Schemas['ApplicationPage']>('GET', '/api/v1/applications?limit=100');
  const appOptions = [
    { value: '', label: t('consent.imports.noApplication') },
    ...(apps.data?.data ?? []).map((a) => ({ value: a.id, label: a.name })),
  ];
  return (
    <div className="grid gap-6">
      <PageHeader title={t('consent.imports.title')} intro={t('consent.imports.intro')} />
      <Card>
        <CardHeader>
          <CardTitle>{t('consent.imports.uploadTitle')}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4">
          <p className="text-sm text-muted-foreground">{t('consent.imports.format')}</p>
          <pre className="overflow-x-auto rounded-md border bg-muted p-3 text-xs">{EXAMPLE}</pre>
          <CsvFileLoader targetId="form-import-csv-csv" />
          <ApiForm
            path="/api/v1/consent/imports"
            testId="form-import-csv"
            submit={t('consent.imports.upload')}
            redirectTo="/consent/imports/{id}"
            errors={{
              invalid_csv_bad_header: t('consent.imports.badHeader'),
              invalid_csv_too_many_rows: t('consent.imports.tooManyRows'),
              invalid_csv_unterminated_quote: t('consent.imports.unterminatedQuote'),
              invalid_csv_empty: t('consent.imports.emptyCsv'),
            }}
            fields={[
              ...(apps.data
                ? [
                    {
                      name: 'application_id',
                      label: t('consent.imports.application'),
                      type: 'select' as const,
                      options: appOptions,
                    },
                  ]
                : []),
              {
                name: 'provenance',
                label: t('consent.imports.provenance'),
                type: 'textarea',
                required: true,
                minLength: 10,
                maxLength: 2000,
                hint: t('consent.imports.provenanceHint'),
              },
              {
                name: 'csv',
                label: t('consent.imports.csvText'),
                type: 'textarea',
                required: true,
                maxLength: 2_000_000,
              },
            ]}
          />
        </CardContent>
      </Card>
      <p className="text-xs text-muted-foreground">{t('consent.imports.noList')}</p>
    </div>
  );
}
