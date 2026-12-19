import type { Schemas } from '@dpdp/shared-types';
import { Alert, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@dpdp/ui';
import type { Metadata } from 'next';
import { AccessDenied } from '@/components/access-denied';
import { api } from '@/lib/api';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { ReportHistory } from './report-history';
import { RequestReportForm } from './request-report';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.reports') };
}

export default async function ReportsPage() {
  const { membership } = await requireWorkspace();
  const result = await api<Schemas['ReportPage']>('GET', '/api/v1/reports?limit=50');
  const t = await getT();

  if (!result.data) {
    if (result.error?.code === 'entitlement_required') {
      return (
        <Alert variant="warning" data-testid="module-not-in-plan">
          {t('reports.notInPlan')}
        </Alert>
      );
    }
    if (result.status === 403 || result.status === 404)
      return <AccessDenied what={t('reports.theReports')} />;
    return <Alert variant="warning">{t('reports.loadFailed')}</Alert>;
  }

  const mayRequest = roleMay(membership.role, 'export', 'reports');
  const mayAuditTrail = membership.role === 'CLIENT_ADMIN' || membership.role === 'AUDITOR';

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('nav.reports')}</h1>
        <p className="text-sm text-muted-foreground">{t('reports.intro')}</p>
      </div>

      {mayRequest ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('reports.requestTitle')}</CardTitle>
            <CardDescription>{t('reports.requestHint')}</CardDescription>
          </CardHeader>
          <CardContent>
            <RequestReportForm mayAuditTrail={mayAuditTrail} />
          </CardContent>
        </Card>
      ) : (
        <p className="text-sm text-muted-foreground" data-testid="no-request-note">
          {t('reports.readOnly')}
        </p>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{t('reports.history')}</CardTitle>
          <CardDescription>{t('reports.historyHint')}</CardDescription>
        </CardHeader>
        <CardContent>
          <ReportHistory initial={result.data.data} />
        </CardContent>
      </Card>
    </div>
  );
}
