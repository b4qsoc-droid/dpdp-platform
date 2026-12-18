import type { Schemas } from '@dpdp/shared-types';
import { Alert, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@dpdp/ui';
import type { Metadata } from 'next';
import { AccessDenied } from '@/components/access-denied';
import { api } from '@/lib/api';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { ReportHistory } from './report-history';
import { RequestReportForm } from './request-report';

export const metadata: Metadata = { title: 'Reports' };

export default async function ReportsPage() {
  const { membership } = await requireWorkspace();
  const result = await api<Schemas['ReportPage']>('GET', '/api/v1/reports?limit=50');

  if (!result.data) {
    if (result.error?.code === 'entitlement_required') {
      return (
        <Alert variant="warning" data-testid="module-not-in-plan">
          The reports module is not part of this workspace&apos;s plan.
        </Alert>
      );
    }
    if (result.status === 403 || result.status === 404) return <AccessDenied what="reports" />;
    return <Alert variant="warning">The reports could not be loaded. Try again shortly.</Alert>;
  }

  const mayRequest = roleMay(membership.role, 'export', 'reports');
  const mayAuditTrail = membership.role === 'CLIENT_ADMIN' || membership.role === 'AUDITOR';

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Reports</h1>
        <p className="text-sm text-muted-foreground">
          Snapshots of your workspace as CSV or PDF. Each file is kept with its checksum, so you can
          show later exactly what was exported and when. Readiness figures are a readiness score,
          not a legal opinion.
        </p>
      </div>

      {mayRequest ? (
        <Card>
          <CardHeader>
            <CardTitle>Request a report</CardTitle>
            <CardDescription>
              Reports are generated in the background. They contain only what your role can already
              see in the workspace.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <RequestReportForm mayAuditTrail={mayAuditTrail} />
          </CardContent>
        </Card>
      ) : (
        <p className="text-sm text-muted-foreground" data-testid="no-request-note">
          Your role can read generated reports but not request new ones.
        </p>
      )}

      <Card>
        <CardHeader>
          <CardTitle>History</CardTitle>
          <CardDescription>
            Newest first. Download links are valid for a few minutes; use Download again for a new
            one.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ReportHistory initial={result.data.data} />
        </CardContent>
      </Card>
    </div>
  );
}
