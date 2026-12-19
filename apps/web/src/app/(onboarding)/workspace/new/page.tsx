import type { Schemas } from '@dpdp/shared-types';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Alert } from '@dpdp/ui';
import { api } from '@/lib/api';
import { homePath, requireMe } from '@/lib/session';
import { CreateWorkspaceForm } from './create-workspace-form';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.createYourWorkspace') };
}

export default async function NewWorkspacePage() {
  const me = await requireMe();
  if (me.memberships.length > 0) redirect(await homePath(me));
  const path = await homePath(me);
  if (path !== '/workspace/new') redirect(path);
  const current = await api<Schemas['CurrentTermsResponse']>('GET', '/api/v1/terms/current');
  const dpa = (current.data?.data ?? []).find((v) => v.acceptance_scope === 'WORKSPACE');
  const document = dpa
    ? await api<Schemas['AgreementDocument']>('GET', `/api/v1/terms/${dpa.agreement_document_id}`)
    : null;
  const t = await getT();
  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-xl font-semibold">{t('workspaceNew.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('workspaceNew.intro')}</p>
      </div>
      {dpa && document?.data ? (
        <CreateWorkspaceForm
          dpa={{
            id: dpa.agreement_document_id,
            title: dpa.title,
            version: dpa.version,
            body: document.data.body,
          }}
        />
      ) : (
        <Alert variant="warning">{t('workspaceNew.noDpa')}</Alert>
      )}
    </div>
  );
}
