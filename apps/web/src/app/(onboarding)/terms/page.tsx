import type { Schemas } from '@dpdp/shared-types';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { api } from '@/lib/api';
import { homePath, requireMe } from '@/lib/session';
import { TermsForm } from './terms-form';

export const metadata: Metadata = { title: 'Agreements' };

export default async function TermsPage() {
  const me = await requireMe();
  const current = await api<Schemas['CurrentTermsResponse']>('GET', '/api/v1/terms/current');
  const open = (current.data?.data ?? []).filter(
    (t) => t.acceptance_scope === 'USER' && !t.accepted,
  );
  if (open.length === 0) redirect(await homePath(me));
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
        <h1 className="text-xl font-semibold">Agreements</h1>
        <p className="text-sm text-muted-foreground">
          Read and accept the agreements below to continue. Each acceptance is recorded with the
          exact version you read.
        </p>
      </div>
      <TermsForm documents={documents} />
    </div>
  );
}
