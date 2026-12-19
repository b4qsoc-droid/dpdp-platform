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
import { ActionButton } from '@/components/governance/action-button';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { RETENTION_TRIGGER_LABEL, listAll } from '@/lib/governance';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { HoldForm } from './hold-form';
import { RuleForm } from './rule-form';

export const metadata: Metadata = { title: 'Retention and legal holds' };

export default async function RetentionPage() {
  const { membership } = await requireWorkspace();
  const [rules, holds] = await Promise.all([
    api<Schemas['RetentionRulePage']>('GET', '/api/v1/retention?limit=100'),
    api<Schemas['LegalHoldPage']>('GET', '/api/v1/legal-holds?limit=100'),
  ]);
  if (!rules.data) return <AccessDenied what="retention rules" />;
  const mayWrite = roleMay(membership.role, 'update', 'retention');
  const mayApprove = roleMay(membership.role, 'approve', 'retention');
  const assets = mayWrite ? await listAll<Schemas['DataAsset']>('/api/v1/data-assets') : [];

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Retention and legal holds</h1>
        <p className="text-sm text-muted-foreground">
          A retention rule says how long a kind of data is kept and why. A legal hold stops erasure
          of what it covers until it is released. The platform records both and blocks erasure
          against an active hold; it never deletes anything on its own.
        </p>
      </div>

      {mayWrite ? (
        <Card>
          <CardHeader>
            <CardTitle>New retention rule</CardTitle>
            <CardDescription>
              The legal basis (statute, contract or policy) is required. A rule needs a retention
              period or a review interval. An approver confirms it; changing an approved rule clears
              the approval.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <RuleForm />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Retention rules</CardTitle>
        </CardHeader>
        <CardContent>
          {rules.data.data.length === 0 ? (
            <EmptyState title="No retention rules yet">Rules you add appear here.</EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Trigger</TableHead>
                  <TableHead>Period</TableHead>
                  <TableHead>Legal basis</TableHead>
                  <TableHead>Approval</TableHead>
                  <TableHead>Next review</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rules.data.data.map((r) => (
                  <TableRow key={r.id} data-testid={`rule-${r.id}`}>
                    <TableCell className="font-medium">{r.name}</TableCell>
                    <TableCell>{RETENTION_TRIGGER_LABEL[r.trigger] ?? r.trigger}</TableCell>
                    <TableCell>
                      {r.retention_period_days ? `${r.retention_period_days} days` : '–'}
                    </TableCell>
                    <TableCell className="max-w-xs">{r.legal_basis}</TableCell>
                    <TableCell>
                      {r.approved_at ? (
                        <Badge variant="success">Approved {formatDate(r.approved_at)}</Badge>
                      ) : (
                        <div className="grid gap-2">
                          <Badge variant="secondary">Not approved</Badge>
                          {mayApprove ? (
                            <ActionButton
                              path={`/api/v1/retention/${r.id}/approve`}
                              label="Approve"
                              failure="The rule was not approved."
                            />
                          ) : null}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>{formatDate(r.next_review_due_at)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {mayWrite ? (
        <Card>
          <CardHeader>
            <CardTitle>New legal hold</CardTitle>
            <CardDescription>
              Name what is held and why. Choose a system or describe the scope. Do not enter names
              or contact details of people.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <HoldForm assets={assets.map((a) => ({ id: a.id, label: a.name }))} />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Legal holds</CardTitle>
        </CardHeader>
        <CardContent>
          {!holds.data || holds.data.data.length === 0 ? (
            <EmptyState title="No legal holds">Holds you add appear here.</EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Reason</TableHead>
                  <TableHead>Scope</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {holds.data.data.map((h) => (
                  <TableRow key={h.id} data-testid={`hold-${h.id}`}>
                    <TableCell className="font-medium">{h.name}</TableCell>
                    <TableCell className="max-w-xs">{h.reason}</TableCell>
                    <TableCell className="max-w-xs">{h.scope_description ?? '–'}</TableCell>
                    <TableCell>
                      {h.status === 'ACTIVE' ? (
                        <div className="grid gap-2">
                          <Badge variant="warning">Active since {formatDate(h.starts_at)}</Badge>
                          {mayApprove ? (
                            <ActionButton
                              path={`/api/v1/legal-holds/${h.id}/release`}
                              label="Release hold"
                              failure="The hold was not released."
                              confirm="Release this legal hold? Erasure it was blocking can then go ahead."
                            />
                          ) : null}
                        </div>
                      ) : (
                        <Badge variant="secondary">Released {formatDate(h.released_at)}</Badge>
                      )}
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
