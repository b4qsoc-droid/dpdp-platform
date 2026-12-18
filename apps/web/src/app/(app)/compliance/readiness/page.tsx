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
import { loadCompliance, READINESS_LABEL, STATUS_LABEL } from '@/lib/compliance';
import { formatDateTime } from '@/lib/format';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { SnapshotButton } from './snapshot-button';

export const metadata: Metadata = { title: 'Readiness' };

export default async function ReadinessPage() {
  const { membership } = await requireWorkspace();
  const compliance = await loadCompliance();
  if (compliance.state !== 'ready') return null;
  if (!compliance.current) {
    return (
      <EmptyState title="No assessment started">
        <Link className="text-primary underline" href="/compliance">
          Start one from the overview
        </Link>{' '}
        to see readiness.
      </EmptyState>
    );
  }
  const [live, snapshots] = await Promise.all([
    api<Schemas['Readiness']>('GET', '/api/v1/readiness'),
    api<Schemas['ReadinessSnapshotPage']>('GET', '/api/v1/readiness/snapshots?limit=10'),
  ]);
  if (!live.data) return <AccessDenied what="readiness" />;
  const r = live.data;
  const maySnapshot =
    roleMay(membership.role, 'approve', 'compliance') && compliance.current.status !== 'ARCHIVED';

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Readiness</h1>
        <p className="text-sm text-muted-foreground" data-testid="readiness-label">
          {READINESS_LABEL}
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader>
            <CardDescription>Readiness score</CardDescription>
            <CardTitle className="text-4xl" data-testid="readiness-score">
              {r.score_percent}%
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-1 text-sm">
            <p data-testid="readiness-counts">
              {r.verified_count} verified of {r.applicable_count} applicable controls
            </p>
            <p className="text-muted-foreground">
              Controls whose applicability is still undetermined count as not verified.{' '}
              {r.excluded_na_count} approved as not applicable{' '}
              {r.excluded_na_count === 1 ? 'is' : 'are'} left out.
            </p>
            <p className="text-xs text-muted-foreground">
              Catalogue {r.catalogue.framework_code} version {r.catalogue.version}
            </p>
          </CardContent>
        </Card>
        <Card className="md:col-span-2">
          <CardHeader>
            <CardDescription>Ready for final assessment?</CardDescription>
            <CardTitle data-testid="readiness-ready">
              {r.ready_for_final_assessment ? (
                <Badge variant="success">Ready</Badge>
              ) : (
                <Badge variant="warning">Not ready</Badge>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-sm">
            {r.ready_for_final_assessment ? (
              <p>
                Every mandatory control is verified and every applicability question that matters is
                answered.
              </p>
            ) : (
              <p>
                Any open mandatory control, and any control whose applicability is not yet
                determined, blocks this. The list below says which.
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Blockers ({r.blockers.length})</CardTitle>
        </CardHeader>
        <CardContent>
          {r.blockers.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="no-blockers">
              Nothing is blocking.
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
                    is mandatory and{' '}
                    {b.reason in STATUS_LABEL
                      ? `is ${STATUS_LABEL[b.reason as Schemas['ControlStatus']].toLowerCase()}`
                      : 'is not verified'}
                    .
                  </li>
                ) : (
                  <li key={i}>
                    {b.count} control{b.count === 1 ? ' has' : 's have'} an applicability that is
                    not determined yet (unanswered questions).
                  </li>
                ),
              )}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Limitations</CardTitle>
          <CardDescription>What this figure does and does not tell you.</CardDescription>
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
          <CardTitle>By status</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2 text-sm">
          {Object.entries(r.breakdown.by_status).map(([status, count]) => (
            <Badge key={status} variant="outline">
              {STATUS_LABEL[status as Schemas['ControlStatus']] ?? status}: {count}
            </Badge>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Snapshots</CardTitle>
          <CardDescription>
            A snapshot stores the score with the catalogue version and limitations of that day, so
            it can be compared later.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {maySnapshot ? <SnapshotButton /> : null}
          {!snapshots.data ? (
            <Alert variant="warning">Snapshots could not be loaded.</Alert>
          ) : snapshots.data.data.length === 0 ? (
            <EmptyState title="No snapshots yet" />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Taken</TableHead>
                  <TableHead>Score</TableHead>
                  <TableHead>Catalogue</TableHead>
                  <TableHead>Ready</TableHead>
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
                    <TableCell>{s.ready_for_final_assessment ? 'Yes' : 'No'}</TableCell>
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
