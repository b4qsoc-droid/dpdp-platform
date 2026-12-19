import type { Schemas } from '@dpdp/shared-types';
import {
  Alert,
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
} from '@dpdp/ui';
import type { Metadata } from 'next';
import { AccessDenied } from '@/components/access-denied';
import { getT } from '@/i18n/server';
import { api } from '@/lib/api';
import { TEMPLATE_STATUS_LABEL_KEY } from '@/lib/document-labels';
import { formatDateTime } from '@/lib/format';
import { requireStaff } from '@/lib/session';
import { ImportTemplateForm } from './import-form';
import { TemplateControlsForm, VersionActions } from './template-actions';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.templates') };
}

const VARIANT: Record<Schemas['TemplateStatus'], 'secondary' | 'success' | 'outline'> = {
  DRAFT: 'secondary',
  APPROVED: 'success',
  RETIRED: 'outline',
};

/**
 * The document template library. Templates are imported exactly as the GRC owner supplied them;
 * the platform writes no policy text. A version can be used by workspaces only once approved, and
 * approval needs the operator to confirm the GRC owner approved that exact version.
 */
export default async function TemplatesPage() {
  const me = await requireStaff();
  const t = await getT();
  const result = await api<Schemas['TemplateList']>('GET', '/api/v1/admin/templates');
  if (!result.data) {
    if (result.status === 403) return <AccessDenied what={t('templates.theLibrary')} />;
    return <Alert variant="warning">{t('templates.loadFailed')}</Alert>;
  }
  // catalogue.manage is SUPER_ADMIN only; the API enforces it, this only hides the controls.
  const mayManage = me.platform_role === 'SUPER_ADMIN';
  const templates = result.data.data;

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('templates.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('templates.intro')}</p>
      </div>

      {mayManage ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('templates.importTitle')}</CardTitle>
            <CardDescription>{t('templates.importHint')}</CardDescription>
          </CardHeader>
          <CardContent>
            <ImportTemplateForm />
          </CardContent>
        </Card>
      ) : (
        <p className="text-sm text-muted-foreground" data-testid="templates-read-only">
          {t('templates.readOnly')}
        </p>
      )}

      {templates.length === 0 ? (
        <EmptyState title={t('templates.none')}>
          <span data-testid="no-templates">{t('templates.noneHint')}</span>
        </EmptyState>
      ) : (
        templates.map((tpl) => (
          <Card key={tpl.id} data-testid={`template-${tpl.code}`}>
            <CardHeader>
              <CardTitle>
                {tpl.code} · {tpl.title}
              </CardTitle>
              <CardDescription>
                {tpl.category}
                {tpl.description ? ` · ${tpl.description}` : ''}
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
              <TemplateControlsForm
                templateId={tpl.id}
                codes={tpl.control_codes}
                mayManage={mayManage}
              />
              <ul className="grid gap-3">
                {tpl.versions.map((v) => (
                  <li key={v.id} className="grid gap-2 rounded-md border p-3 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">
                        {t('templates.versionNo', { n: v.version })}
                      </span>
                      <Badge variant={VARIANT[v.status]} data-testid="template-version-status">
                        {t(TEMPLATE_STATUS_LABEL_KEY[v.status])}
                      </Badge>
                      <span className="text-muted-foreground">
                        {t('templates.imported', { date: formatDateTime(v.created_at) })}
                      </span>
                      {v.approved_at ? (
                        <span className="text-muted-foreground">
                          {t('templates.approvedOn', { date: formatDateTime(v.approved_at) })}
                        </span>
                      ) : null}
                    </div>
                    <div className="font-mono text-xs text-muted-foreground" title={v.content_hash}>
                      {t('documents.hash', { hash: v.content_hash.slice(0, 16) })}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {v.placeholders.length > 0
                        ? t('templates.placeholders', {
                            names: v.placeholders.map((p) => `{{${p}}}`).join(', '),
                          })
                        : t('templates.noPlaceholders')}
                    </div>
                    <VersionActions versionId={v.id} status={v.status} mayManage={mayManage} />
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        ))
      )}
    </div>
  );
}
