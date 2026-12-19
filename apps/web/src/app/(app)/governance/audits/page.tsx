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
import { AccessDenied } from '@/components/access-denied';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import {
  AUDIT_STATUS_LABEL,
  FINDING_NEXT,
  FINDING_STATUS_LABEL,
  SEVERITY_LABEL,
  listAll,
  memberLabels,
} from '@/lib/governance';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { FindingActions } from './finding-actions';
import { AuditForm, FindingForm } from './forms';

export const metadata: Metadata = { title: 'Audits and findings' };

export default async function AuditsPage() {
  const { membership } = await requireWorkspace();
  const [audits, findings, names] = await Promise.all([
    api<Schemas['AuditPage']>('GET', '/api/v1/audits?limit=100'),
    api<Schemas['FindingPage']>('GET', '/api/v1/findings?limit=100'),
    memberLabels(),
  ]);
  if (!audits.data) return <AccessDenied what="audits" />;
  const mayCreateAudit = roleMay(membership.role, 'create', 'audits');
  const mayCreateFinding = roleMay(membership.role, 'create', 'audits');
  const mayUpdate = roleMay(membership.role, 'update', 'audits');
  const mayApprove = roleMay(membership.role, 'approve', 'audits');
  const auditTitles = new Map(audits.data.data.map((a) => [a.id, a.title]));
  const scoped = membership.role === 'AUDITOR';
  const allAudits = await listAll<Schemas['Audit']>('/api/v1/audits');

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Audits and findings</h1>
        <p className="text-sm text-muted-foreground">
          {scoped
            ? 'The audits you have been given access to, and their findings. You can read them; you cannot change anything.'
            : 'Plan an audit, record what it found, and follow each finding to a retest and a close. A finding closes only after a passed retest.'}
        </p>
      </div>

      {mayCreateAudit ? (
        <Card>
          <CardHeader>
            <CardTitle>Plan an audit</CardTitle>
            <CardDescription>
              This records an engagement. It does not make an audit independent or satisfy any
              statutory audit requirement.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <AuditForm />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Audits</CardTitle>
        </CardHeader>
        <CardContent>
          {audits.data.data.length === 0 ? (
            <EmptyState title="No audits">Audits you plan appear here.</EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Audit</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Findings</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {audits.data.data.map((a) => (
                  <TableRow key={a.id} data-testid={`audit-${a.id}`}>
                    <TableCell className="font-medium">{a.title}</TableCell>
                    <TableCell>{a.audit_type === 'INTERNAL' ? 'Internal' : 'External'}</TableCell>
                    <TableCell>{AUDIT_STATUS_LABEL[a.status] ?? a.status}</TableCell>
                    <TableCell>
                      {Object.entries(a.finding_counts)
                        .map(([s, n]) => `${n} ${(FINDING_STATUS_LABEL[s] ?? s).toLowerCase()}`)
                        .join(', ') || 'None'}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {mayCreateFinding && allAudits.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Add a finding</CardTitle>
          </CardHeader>
          <CardContent>
            <FindingForm
              audits={allAudits.map((a) => ({ id: a.id, label: a.title }))}
              owners={[...names].map(([id, label]) => ({ id, label }))}
            />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Findings</CardTitle>
        </CardHeader>
        <CardContent>
          {!findings.data || findings.data.data.length === 0 ? (
            <EmptyState title="No findings">Findings you record appear here.</EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Finding</TableHead>
                  <TableHead>Audit</TableHead>
                  <TableHead>Severity</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Owner</TableHead>
                  <TableHead>Due</TableHead>
                  {mayUpdate ? <TableHead>Next</TableHead> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {findings.data.data.map((f) => (
                  <TableRow key={f.id} data-testid={`finding-${f.id}`}>
                    <TableCell className="font-medium">{f.title}</TableCell>
                    <TableCell>{(f.audit_id && auditTitles.get(f.audit_id)) ?? '–'}</TableCell>
                    <TableCell>{SEVERITY_LABEL[f.severity] ?? f.severity}</TableCell>
                    <TableCell>
                      <Badge variant={f.status === 'CLOSED' ? 'success' : 'secondary'}>
                        {FINDING_STATUS_LABEL[f.status] ?? f.status}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {f.owner_user_id ? (names.get(f.owner_user_id) ?? 'A team member') : '–'}
                    </TableCell>
                    <TableCell>{formatDate(f.due_at)}</TableCell>
                    {mayUpdate ? (
                      <TableCell>
                        <FindingActions
                          id={f.id}
                          canRetest={f.status === 'RETEST'}
                          moves={(FINDING_NEXT[f.status] ?? []).filter(
                            (m) => m.to !== 'RISK_ACCEPTED' || mayApprove,
                          )}
                        />
                      </TableCell>
                    ) : null}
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
