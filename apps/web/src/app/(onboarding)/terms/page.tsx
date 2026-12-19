import type { Schemas } from '@dpdp/shared-types';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { api } from '@/lib/api';
import { homePath, requireMe } from '@/lib/session';
import { TermsForm } from './terms-form';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.agreements') };
}

export default async function TermsPage() {
  const me = await requireMe();
  const current = await api<Schemas['CurrentTermsResponse']>('GET', '/api/v1/terms/current');
  const open = (current.data?.data ?? []).filter(
    (v) => v.acceptance_scope === 'USER' && !v.accepted,
  );
  if (open.length === 0) redirect(await homePath(me));
  const t = await getT();
  const documents = await Promise.all(
    open.map(async (version) => {
      const document = await api<Schemas['AgreementDocument']>(
        'GET',
        `/api/v1/terms/${version.agreement_document_id}`,
      );
      return { version, body: document.data?.body ?? null };
    }),
  );
  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-xl font-semibold">{t('terms.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('terms.intro')}</p>
      </div>
      <TermsForm documents={documents} />
    </div>
  );
}
