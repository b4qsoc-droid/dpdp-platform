import type { Schemas } from '@dpdp/shared-types';
import {
  Alert,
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
import { EvidenceStatusBadge, ScanBadge } from '@/components/governance/badges';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import {
  EVIDENCE_TYPE_LABEL,
  SCAN_MEANING,
  cursorParam,
  listAll,
  memberLabels,
} from '@/lib/governance';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { DownloadButton } from './download-button';
import { EvidenceForm } from './evidence-form';

export const metadata: Metadata = { title: 'Evidence' };

const PAGE = 25;

export default async function EvidencePage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const { membership } = await requireWorkspace();
  const cursor = cursorParam((await searchParams).cursor);
  const evidence = await api<Schemas['EvidencePage']>(
    'GET',
    `/api/v1/evidence?limit=${PAGE}${cursor ? `&cursor=${cursor}` : ''}`,
  );
  if (!evidence.data) return <AccessDenied what="evidence" />;
  const mayCreate = roleMay(membership.role, 'create', 'evidence');
  const [controls, names] = await Promise.all([
    mayCreate && roleMay(membership.role, 'read', 'compliance')
      ? listAll<Schemas['ComplianceControl']>('/api/v1/controls')
      : Promise.resolve([]),
    memberLabels(),
  ]);
  const list = evidence.data.data;
  const hasPending = list.some((e) => e.file?.scan_status === 'PENDING');

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Evidence</h1>
        <p className="text-sm text-muted-foreground">
          Files, links and statements that show a control is in place. Evidence counts toward a
          control only after a different person reviews and accepts it.
        </p>
      </div>

      <Alert variant="warning" data-testid="scanner-notice">
        <p className="font-medium">Uploaded files are checked by a malware scanner.</p>
        <p className="mt-1">
          Until a file has been scanned it stays <strong>pending scan</strong>, and a file that is
          pending scan cannot be approved or downloaded. If no scanner is running in this
          environment (the default for a local set-up), it stays pending. Evidence that is a link, a
          system record or an attestation has no file and can be reviewed now.
        </p>
      </Alert>

      <Card>
        <CardHeader>
          <CardTitle>
            {list.length} item{list.length === 1 ? '' : 's'} on this page
          </CardTitle>
          {hasPending ? <CardDescription>{SCAN_MEANING.PENDING}</CardDescription> : null}
        </CardHeader>
        <CardContent>
          {list.length === 0 ? (
            <EmptyState title={cursor ? 'No more evidence' : 'No evidence yet'}>
              {cursor ? null : mayCreate ? 'Add the first item below.' : null}
            </EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Title</TableHead>
                  <TableHead>Source</TableHead>
                  <TableHead>Collected</TableHead>
                  <TableHead>Expires</TableHead>
                  <TableHead>Controls</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>File</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody data-testid="evidence-rows">
                {list.map((e) => (
                  <TableRow key={e.id} data-testid={`evidence-${e.id}`}>
                    <TableCell>
                      <span className="font-medium">{e.title}</span>
                      <div className="text-xs text-muted-foreground">
                        {EVIDENCE_TYPE_LABEL[e.evidence_type]} · added by{' '}
                        {names.get(e.submitted_by_id) ?? 'a team member'}
                      </div>
                    </TableCell>
                    <TableCell>{e.source}</TableCell>
                    <TableCell>{formatDate(e.collected_at)}</TableCell>
                    <TableCell>{formatDate(e.expires_at)}</TableCell>
                    <TableCell>{e.links.filter((l) => l.control_id).length}</TableCell>
                    <TableCell>
                      <EvidenceStatusBadge status={e.status} />
                    </TableCell>
                    <TableCell>
                      {e.file ? (
                        <div className="grid gap-1">
                          <ScanBadge status={e.file.scan_status} />
                          {e.file.scan_status === 'CLEAN' ? (
                            <DownloadButton evidenceId={e.id} />
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              Cannot be downloaded
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-muted-foreground">No file</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <nav aria-label="Pages" className="mt-3 flex gap-4 text-sm">
            {cursor ? (
              <Link className="text-primary underline" href="/governance/evidence">
                First page
              </Link>
            ) : null}
            {evidence.data.next_cursor ? (
              <Link
                className="text-primary underline"
                href={`/governance/evidence?cursor=${evidence.data.next_cursor}`}
              >
                Next page
              </Link>
            ) : null}
          </nav>
        </CardContent>
      </Card>

      {mayCreate ? (
        <Card>
          <CardHeader>
            <CardTitle>Add evidence</CardTitle>
            <CardDescription>
              Files go straight from your browser to private storage, then wait for review.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <EvidenceForm
              controls={controls.map((c) => ({ id: c.id, label: `${c.code}: ${c.title}` }))}
            />
          </CardContent>
        </Card>
      ) : (
        <p className="text-sm text-muted-foreground">Your role can read evidence but not add it.</p>
      )}
    </div>
  );
}
