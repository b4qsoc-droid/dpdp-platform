import type { Schemas } from '@dpdp/shared-types';
import { Alert, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { AccessDenied } from '@/components/access-denied';
import { getT } from '@/i18n/server';
import { api } from '@/lib/api';
import { memberNames } from '@/lib/compliance';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { NewDocumentForm } from './new-document-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.newDocument') };
}

export default async function NewDocumentPage() {
  const { membership } = await requireWorkspace();
  const t = await getT();
  if (!roleMay(membership.role, 'create', 'compliance'))
    return <AccessDenied what={t('documents.creating')} />;

  const [templates, names] = await Promise.all([
    api<Schemas['ApprovedTemplateList']>('GET', '/api/v1/document-templates'),
    memberNames(),
  ]);
  if (!templates.data) {
    if (templates.error?.code === 'entitlement_required') {
      return (
        <Alert variant="warning" data-testid="module-not-in-plan">
          {t('documents.notInPlan')}
        </Alert>
      );
    }
    return <Alert variant="warning">{t('documents.templatesLoadFailed')}</Alert>;
  }
  const members = [...names.entries()].map(([id, name]) => ({ id, name }));

  return (
    <div className="grid gap-6">
      <div>
        <Link className="text-sm text-primary underline" href="/documents">
          {t('documents.back')}
        </Link>
        <h1 className="mt-1 text-2xl font-semibold">{t('documents.new')}</h1>
        <p className="text-sm text-muted-foreground">{t('documents.newIntro')}</p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>{t('documents.newTitle')}</CardTitle>
          <CardDescription>{t('documents.linkNote')}</CardDescription>
        </CardHeader>
        <CardContent>
          <NewDocumentForm templates={templates.data.data} members={members} />
        </CardContent>
      </Card>
    </div>
  );
}
