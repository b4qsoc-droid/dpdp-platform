import type { Schemas } from '@dpdp/shared-types';
import {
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
import { formatDateTime } from '@/lib/format';
import { INCIDENT_STATUS_LABEL, SEVERITY_LABEL, cursorParam } from '@/lib/governance';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { ReportForm } from './report-form';

export const metadata: Metadata = { title: 'Breach and incidents' };

const PAGE = 25;

export default async function BreachPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const { membership } = await requireWorkspace();
  const cursor = cursorParam((await searchParams).cursor);
  const incidents = await api<Schemas['IncidentPage']>(
    'GET',
    `/api/v1/incidents?limit=${PAGE}${cursor ? `&cursor=${cursor}` : ''}`,
  );
  if (!incidents.data) return <AccessDenied what="incidents" />;
  const list = incidents.data.data;
  const mayCreate = roleMay(membership.role, 'create', 'incidents');

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Breach and incidents</h1>
        <p className="text-sm text-muted-foreground">
          Record an incident when your organisation becomes aware of it. The platform starts a
          72-hour clock from that moment and creates the notice and report tasks. Whether a report
          is legally required, and what it must say, is for your legal owner to decide.
        </p>
      </div>

      {mayCreate ? (
        <Card>
          <CardHeader>
            <CardTitle>Report an incident</CardTitle>
            <CardDescription>
              Describe what happened without personal data: no names, contact details or identifiers
              of the people affected.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ReportForm />
          </CardContent>
        </Card>
      ) : null}

      {list.length === 0 ? (
        <EmptyState title="No incidents recorded">
          Incidents you report appear here with their deadline.
        </EmptyState>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>Incidents</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Reference</TableHead>
                  <TableHead>Title</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Severity</TableHead>
                  <TableHead>Aware at</TableHead>
                  <TableHead>Report due</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.map((i) => (
                  <TableRow key={i.id} data-testid={`incident-${i.id}`}>
                    <TableCell>{i.reference}</TableCell>
                    <TableCell>
                      <Link href={`/governance/breach/${i.id}`} className="font-medium underline">
                        {i.title}
                      </Link>
                    </TableCell>
                    <TableCell>
                      <Badge variant={i.status === 'CLOSED' ? 'secondary' : 'warning'}>
                        {INCIDENT_STATUS_LABEL[i.status] ?? i.status}
                      </Badge>
                    </TableCell>
                    <TableCell>{SEVERITY_LABEL[i.severity] ?? i.severity}</TableCell>
                    <TableCell>{formatDateTime(i.aware_at)}</TableCell>
                    <TableCell>{formatDateTime(i.effective_report_due_at)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {incidents.data.next_cursor ? (
              <p className="mt-3 text-sm">
                <Link
                  className="underline"
                  href={`/governance/breach?cursor=${incidents.data.next_cursor}`}
                >
                  Next page
                </Link>
              </p>
            ) : null}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
