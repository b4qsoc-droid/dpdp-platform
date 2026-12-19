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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { AccessDenied } from '@/components/access-denied';
import { api } from '@/lib/api';
import { loadCompliance, READINESS_LABEL_KEY, STATUS_LABEL_KEY } from '@/lib/compliance';
import { formatDateTime } from '@/lib/format';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { SnapshotButton } from './snapshot-button';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.readiness') };
}

export default async function ReadinessPage() {
  const { membership } = await requireWorkspace();
  const compliance = await loadCompliance();
  const t = await getT();
  const statusLabel = (s: string) =>
    s in STATUS_LABEL_KEY ? t(STATUS_LABEL_KEY[s as Schemas['ControlStatus']]) : s;
  if (compliance.state !== 'ready') return null;
  if (!compliance.current) {
    return (
      <EmptyState title={t('assessment.noneStarted')}>
        {t.rich('readiness.startFromOverview', {
          link: (chunks) => (
            <Link className="text-primary underline" href="/compliance">
              {chunks}
            </Link>
          ),
        })}
      </EmptyState>
    );
  }
  const [live, snapshots] = await Promise.all([
    api<Schemas['Readiness']>('GET', '/api/v1/readiness'),
    api<Schemas['ReadinessSnapshotPage']>('GET', '/api/v1/readiness/snapshots?limit=10'),
  ]);
  if (!live.data) return <AccessDenied what={t('readiness.theReadiness')} />;
  const r = live.data;
  const maySnapshot =
    roleMay(membership.role, 'approve', 'compliance') && compliance.current.status !== 'ARCHIVED';

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('compliance.tabs.readiness')}</h1>
        <p className="text-sm text-muted-foreground" data-testid="readiness-label">
          {t(READINESS_LABEL_KEY)}
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader>
            <CardDescription>{t('readiness.score')}</CardDescription>
            <CardTitle className="text-4xl" data-testid="readiness-score">
              {r.score_percent}%
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-1 text-sm">
            <p data-testid="readiness-counts">
              {t('readiness.verifiedOf', {
                verified: r.verified_count,
                applicable: r.applicable_count,
              })}
            </p>
            <p className="text-muted-foreground">
              {t('readiness.undeterminedNote')}{' '}
              {t.plural('readiness.excludedNa', r.excluded_na_count)}
            </p>
            <p className="text-xs text-muted-foreground">
              {t('compliance.catalogue', {
                framework: r.catalogue.framework_code,
                version: r.catalogue.version,
              })}
            </p>
          </CardContent>
        </Card>
        <Card className="md:col-span-2">
          <CardHeader>
            <CardDescription>{t('readiness.readyQuestion')}</CardDescription>
            <CardTitle data-testid="readiness-ready">
              {r.ready_for_final_assessment ? (
                <Badge variant="success">{t('readiness.ready')}</Badge>
              ) : (
                <Badge variant="warning">{t('readiness.notReady')}</Badge>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-sm">
            {r.ready_for_final_assessment ? (
              <p>{t('readiness.readyBody')}</p>
            ) : (
              <p>{t('readiness.notReadyBody')}</p>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t('readiness.blockers', { count: r.blockers.length })}</CardTitle>
        </CardHeader>
        <CardContent>
          {r.blockers.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="no-blockers">
              {t('readiness.nothingBlocking')}
            </p>
          ) : (
            <ul className="grid gap-1 text-sm" data-testid="readiness-blockers">
              {r.blockers.map((b, i) =>
                b.kind === 'MANDATORY_CONTROL_OPEN' ? (
                  <li key={i}>
                    <Link
                      className="font-medium text-primary underline"
                      href={`/compliance/controls/${b.control_id}`}
                    >
                      {b.control_code}
                    </Link>{' '}
                    {b.reason in STATUS_LABEL_KEY
                      ? t('readiness.mandatoryIs', {
                          status: statusLabel(b.reason).toLocaleLowerCase(t.locale),
                        })
                      : t('readiness.mandatoryNotVerified')}
                  </li>
                ) : (
                  <li key={i}>{t.plural('readiness.undeterminedBlocker', b.count)}</li>
                ),
              )}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('readiness.limitations')}</CardTitle>
          <CardDescription>{t('readiness.limitationsHint')}</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="grid gap-2 text-sm" data-testid="readiness-limitations">
            {r.limitations.map((l) => (
              <li key={l.code}>{l.message}</li>
            ))}
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('readiness.byStatus')}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2 text-sm">
          {Object.entries(r.breakdown.by_status).map(([status, count]) => (
            <Badge key={status} variant="outline">
              {statusLabel(status)}: {count}
            </Badge>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('readiness.snapshots')}</CardTitle>
          <CardDescription>{t('readiness.snapshotsHint')}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {maySnapshot ? <SnapshotButton /> : null}
          {!snapshots.data ? (
            <Alert variant="warning">{t('readiness.snapshotsFailed')}</Alert>
          ) : snapshots.data.data.length === 0 ? (
            <EmptyState title={t('readiness.noSnapshots')} />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('readiness.col.taken')}</TableHead>
                  <TableHead>{t('readiness.col.score')}</TableHead>
                  <TableHead>{t('readiness.col.catalogue')}</TableHead>
                  <TableHead>{t('readiness.col.ready')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody data-testid="snapshot-rows">
                {snapshots.data.data.map((s) => (
                  <TableRow key={s.snapshot_id}>
                    <TableCell>{formatDateTime(s.computed_at)}</TableCell>
                    <TableCell>{s.score_percent}%</TableCell>
                    <TableCell>
                      {s.catalogue.framework_code} {s.catalogue.version}
                    </TableCell>
                    <TableCell>
                      {s.ready_for_final_assessment ? t('common.yes') : t('common.no')}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
