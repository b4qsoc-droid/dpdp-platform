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
import { describeError, send } from '@/lib/client-api';
import { formatDateTime } from '@/lib/format';
import { FAILURE_LABEL, JOB_STATUS_LABEL, REPORT_LABEL } from './report-labels';

const POLL_MS = 2500;
const VARIANT: Record<Schemas['JobStatus'], 'success' | 'warning' | 'destructive' | 'secondary'> = {
  QUEUED: 'secondary',
  RUNNING: 'secondary',
  SUCCEEDED: 'success',
  FAILED: 'destructive',
  CANCELLED: 'warning',
};

export function ReportHistory({ initial }: { initial: Schemas['Report'][] }) {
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
          ? 'The file store is not available, so the file cannot be downloaded right now.'
          : describeError(result, 'We could not get a download link.'),
      );
      return;
    }
    // A short-lived signed link to the private bucket; the browser downloads it directly.
    window.location.assign(url);
  }

  if (initial.length === 0) {
    return (
      <EmptyState title="No reports yet">
        <span data-testid="no-reports">Reports you request appear here.</span>
      </EmptyState>
    );
  }

  return (
    <div className="grid gap-3">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Table data-testid="report-history">
        <TableHeader>
          <TableRow>
            <TableHead>Report</TableHead>
            <TableHead>Requested</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Details</TableHead>
            <TableHead className="text-right">File</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {initial.map((r) => (
            <TableRow key={r.id} data-testid="report-row" data-status={r.status}>
              <TableCell>
                {REPORT_LABEL[r.type]}
                {r.from && r.to ? (
                  <span className="block text-xs text-muted-foreground">
                    {formatDateTime(r.from)} to {formatDateTime(r.to)} (end excluded)
                  </span>
                ) : null}
              </TableCell>
              <TableCell>{formatDateTime(r.requested_at)}</TableCell>
              <TableCell>
                <Badge variant={VARIANT[r.status]} data-testid="report-status">
                  {JOB_STATUS_LABEL[r.status]}
                </Badge>
                {r.status === 'FAILED' ? (
                  <span className="block text-xs text-muted-foreground">
                    {(r.error_code && FAILURE_LABEL[r.error_code]) ??
                      'The report could not be made.'}
                  </span>
                ) : null}
              </TableCell>
              <TableCell className="text-xs text-muted-foreground">
                {r.status === 'SUCCEEDED' ? (
                  <>
                    <span className="block">Generated {formatDateTime(r.generated_at)}</span>
                    {r.row_count !== null ? (
                      <span className="block">{r.row_count} rows</span>
                    ) : null}
                    {r.sha256 ? (
                      <span className="block font-mono" title={r.sha256}>
                        SHA-256 {r.sha256.slice(0, 12)}…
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
                    {busyId === r.id ? 'Preparing…' : 'Download'}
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
