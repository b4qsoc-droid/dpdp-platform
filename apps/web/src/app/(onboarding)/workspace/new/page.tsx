import type { Schemas } from '@dpdp/shared-types';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Alert } from '@dpdp/ui';
import { api } from '@/lib/api';
import { homePath, requireMe } from '@/lib/session';
import { CreateWorkspaceForm } from './create-workspace-form';

export const metadata: Metadata = { title: 'Create your workspace' };

export default async function NewWorkspacePage() {
  const me = await requireMe();
  if (me.memberships.length > 0) redirect(await homePath(me));
  const path = await homePath(me);
  if (path !== '/workspace/new') redirect(path);
  const current = await api<Schemas['CurrentTermsResponse']>('GET', '/api/v1/terms/current');
  const dpa = (current.data?.data ?? []).find((t) => t.acceptance_scope === 'WORKSPACE');
  const document = dpa
    ? await api<Schemas['AgreementDocument']>('GET', `/api/v1/terms/${dpa.agreement_document_id}`)
    : null;
  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-xl font-semibold">Create your workspace</h1>
        <p className="text-sm text-muted-foreground">
          A workspace is your organisation&apos;s private space. You become its client admin and
          start on a trial plan.
        </p>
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
        <Alert variant="warning">
          No data processing agreement is published yet, so a workspace cannot be created. An
          administrator must publish one first.
        </Alert>
      )}
    </div>
  );
}
