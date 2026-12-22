import type { Schemas } from '@dpdp/shared-types';
import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/consent/api-controls';
import { LoadError, PageHeader } from '@/components/consent/page-bits';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { humanize, statusVariant } from '@/lib/labels';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('consent.imports.detailTitle') };
}

export default async function ImportPage({ params }: { params: Promise<{ id: string }> }) {
  const t = await getT();
  const { id } = await params;
  const { me, membership } = await requireWorkspace();
  const res = await api<Schemas['ConsentImport']>(
    'GET',
    `/api/v1/consent/imports/${encodeURIComponent(id)}`,
  );
  if (res.status === 404) notFound();
  if (!res.data) {
    return (
      <div className="grid gap-4">
        <PageHeader title={t('consent.imports.detailTitle')} />
        <LoadError result={res} what={t('consent.imports.detailTitle')} />
      </div>
    );
  }
  const b = res.data;
  const report = b.validation_report;
  const mayValidate = roleMay(membership.role, 'update', 'consent');
  const mayApprove = roleMay(membership.role, 'approve', 'consent');
  const own = b.uploaded_by_id === me.user.id;
  // FAILED after approval can be approved again to resume (the API decides).
  const canApprove = b.status === 'VALIDATED' || (b.status === 'FAILED' && b.approved_at !== null);
  const steps = [
    { label: t('consent.imports.stepUploaded'), at: b.created_at },
    { label: t('consent.imports.stepApproved'), at: b.approved_at },
    { label: t('consent.imports.stepCompleted'), at: b.completed_at },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader title={t('consent.imports.detailTitle')}>
        <Link href="/consent/imports" className="text-sm text-primary underline">
          {t('consent.imports.newImport')}
        </Link>
      </PageHeader>
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            {t('consent.imports.rows', { n: b.row_count })}
            <Badge variant={statusVariant(b.status)} data-testid="import-status">
              {humanize(b.status)}
            </Badge>
          </CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 text-sm">
          <div>
            <p className="font-medium">{t('consent.imports.provenance')}</p>
            <p className="whitespace-pre-line">{b.provenance}</p>
          </div>
          <p>
            {t('consent.imports.counts', {
              accepted: b.accepted_count,
              rejected: b.rejected_count,
            })}
          </p>
          <ol
            className="grid gap-1"
            data-testid="import-timeline"
            aria-label={t('consent.imports.timeline')}
          >
            {steps.map((s) => (
              <li key={s.label}>
                {s.label}: {s.at ? formatDateTime(s.at) : t('consent.imports.notYet')}
              </li>
            ))}
          </ol>
          <div className="flex flex-wrap items-start gap-3">
            {b.status === 'UPLOADED' && mayValidate ? (
              <ActionButton
                path={`/api/v1/consent/imports/${b.id}/validate`}
                submit={t('consent.imports.validate')}
                success={t('consent.imports.validated')}
                testId="import-validate"
              />
            ) : null}
            {canApprove && mayApprove ? (
              own ? (
                <p className="text-sm" data-testid="import-needs-other">
                  {t('consent.imports.needsOtherAdmin')}
                </p>
              ) : (
                <ActionButton
                  path={`/api/v1/consent/imports/${b.id}/approve`}
                  submit={t('consent.imports.approve')}
                  confirm={t('consent.imports.approveConfirm')}
                  testId="import-approve"
                />
              )
            ) : null}
          </div>
          {b.status === 'REJECTED' ? (
            <p className="text-destructive">{t('consent.imports.rejectedNote')}</p>
          ) : null}
        </CardContent>
      </Card>

      {report ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('consent.imports.report')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3">
            <p className="text-sm" data-testid="import-report-summary">
              {t('consent.imports.reportSummary', {
                rows: report.row_count,
                errors: report.error_count,
              })}
            </p>
            {report.errors.length > 0 ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('consent.imports.row')}</TableHead>
                    <TableHead>{t('consent.imports.code')}</TableHead>
                    <TableHead>{t('consent.imports.meaning')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody data-testid="import-errors">
                  {report.errors.map((e, i) => (
                    <TableRow key={`${e.row}-${e.code}-${i}`}>
                      <TableCell>{e.row === 0 ? t('consent.imports.headerRow') : e.row}</TableCell>
                      <TableCell>
                        <code>{e.code}</code>
                      </TableCell>
                      <TableCell>{t(`consent.imports.codes.${e.code}`)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : null}
            {report.errors_truncated ? (
              <p className="text-xs text-muted-foreground">{t('consent.imports.truncated')}</p>
            ) : null}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
