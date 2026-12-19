'use client';

import type { Schemas } from '@dpdp/shared-types';
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';
import { formatDateTime } from '@/lib/format';
import { FAILURE_LABEL_KEY, JOB_STATUS_LABEL_KEY, REPORT_LABEL_KEY } from './report-labels';

const POLL_MS = 2500;
const VARIANT: Record<Schemas['JobStatus'], 'success' | 'warning' | 'destructive' | 'secondary'> = {
  QUEUED: 'secondary',
  RUNNING: 'secondary',
  SUCCEEDED: 'success',
  FAILED: 'destructive',
  CANCELLED: 'warning',
};

export function ReportHistory({ initial }: { initial: Schemas['Report'][] }) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const waiting = initial.some((r) => r.status === 'QUEUED' || r.status === 'RUNNING');

  // The worker generates the file; ask the server for fresh rows while one is on its way.
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => router.refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, router]);

  async function download(id: string) {
    setBusyId(id);
    setError(null);
    const result = await send<Schemas['ReportDetail']>('GET', `/api/v1/reports/${id}`);
    setBusyId(null);
    const url = result.data?.download?.url;
    if (!result.ok || !url) {
      setError(
        result.code === 'storage_unavailable'
          ? t('reports.storageUnavailable')
          : describeError(t, result, t('reports.linkFailed')),
      );
      return;
    }
    // A short-lived signed link to the private bucket; the browser downloads it directly.
    window.location.assign(url);
  }

  if (initial.length === 0) {
    return (
      <EmptyState title={t('reports.noneYet')}>
        <span data-testid="no-reports">{t('reports.noneYetHint')}</span>
      </EmptyState>
    );
  }

  return (
    <div className="grid gap-3">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Table data-testid="report-history">
        <TableHeader>
          <TableRow>
            <TableHead>{t('reports.report')}</TableHead>
            <TableHead>{t('reports.col.requested')}</TableHead>
            <TableHead>{t('controls.col.status')}</TableHead>
            <TableHead>{t('reports.col.details')}</TableHead>
            <TableHead className="text-right">{t('reports.col.file')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {initial.map((r) => (
            <TableRow key={r.id} data-testid="report-row" data-status={r.status}>
              <TableCell>
                {REPORT_LABEL_KEY[r.type] ? t(REPORT_LABEL_KEY[r.type]) : r.type}
                {r.from && r.to ? (
                  <span className="block text-xs text-muted-foreground">
                    {t('reports.range', { from: formatDateTime(r.from), to: formatDateTime(r.to) })}
                  </span>
                ) : null}
              </TableCell>
              <TableCell>{formatDateTime(r.requested_at)}</TableCell>
              <TableCell>
                <Badge variant={VARIANT[r.status]} data-testid="report-status">
                  {t(JOB_STATUS_LABEL_KEY[r.status])}
                </Badge>
                {r.status === 'FAILED' ? (
                  <span className="block text-xs text-muted-foreground">
                    {t(
                      (r.error_code && FAILURE_LABEL_KEY[r.error_code]) || 'reports.failedGeneric',
                    )}
                  </span>
                ) : null}
              </TableCell>
              <TableCell className="text-xs text-muted-foreground">
                {r.status === 'SUCCEEDED' ? (
                  <>
                    <span className="block">
                      {t('reports.generated', { date: formatDateTime(r.generated_at) })}
                    </span>
                    {r.row_count !== null ? (
                      <span className="block">{t.plural('reports.rows', r.row_count)}</span>
                    ) : null}
                    {r.sha256 ? (
                      <span className="block font-mono" title={r.sha256}>
                        {t('reports.sha', { hash: r.sha256.slice(0, 12) })}
                      </span>
                    ) : null}
                  </>
                ) : (
                  '–'
                )}
              </TableCell>
              <TableCell className="text-right">
                {r.status === 'SUCCEEDED' ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busyId === r.id}
                    onClick={() => download(r.id)}
                    data-testid="report-download"
                  >
                    {busyId === r.id ? t('reports.preparing') : t('reports.download')}
                  </Button>
                ) : null}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
