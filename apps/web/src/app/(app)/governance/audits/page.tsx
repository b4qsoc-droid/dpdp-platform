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
import { getT } from '@/i18n/server';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import {
  AUDIT_NEXT,
  AUDIT_STATUS_LABEL_KEY,
  FINDING_EDITABLE,
  FINDING_NEXT,
  FINDING_STATUS_LABEL_KEY,
  SEVERITY_LABEL_KEY,
  labelOf,
  listAll,
  memberLabels,
} from '@/lib/governance';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { AuditActions } from './audit-actions';
import { FindingActions } from './finding-actions';
import { FindingEdit } from './finding-edit';
import { AuditForm, FindingForm } from './forms';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('governance.meta.audits') };
}

export default async function AuditsPage() {
  const { membership } = await requireWorkspace();
  const t = await getT();
  const [audits, findings, names] = await Promise.all([
    api<Schemas['AuditPage']>('GET', '/api/v1/audits?limit=100'),
    api<Schemas['FindingPage']>('GET', '/api/v1/findings?limit=100'),
    memberLabels(),
  ]);
  if (!audits.data) return <AccessDenied what={t('governance.audits.theAudits')} />;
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
        <h1 className="text-2xl font-semibold">{t('governance.audits.title')}</h1>
        <p className="text-sm text-muted-foreground">
          {scoped ? t('governance.audits.introScoped') : t('governance.audits.intro')}
        </p>
      </div>

      {mayCreateAudit ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('governance.audits.planTitle')}</CardTitle>
            <CardDescription>{t('governance.audits.planHelp')}</CardDescription>
          </CardHeader>
          <CardContent>
            <AuditForm />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{t('governance.audits.audits')}</CardTitle>
        </CardHeader>
        <CardContent>
          {audits.data.data.length === 0 ? (
            <EmptyState title={t('governance.audits.noAudits')}>
              {t('governance.audits.noAuditsBody')}
            </EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('governance.audits.col.audit')}</TableHead>
                  <TableHead>{t('governance.audits.col.type')}</TableHead>
                  <TableHead>{t('governance.audits.col.status')}</TableHead>
                  <TableHead>{t('governance.audits.col.findings')}</TableHead>
                  {mayUpdate ? <TableHead>{t('governance.audits.col.next')}</TableHead> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {audits.data.data.map((a) => (
                  <TableRow key={a.id} data-testid={`audit-${a.id}`}>
                    <TableCell className="font-medium">{a.title}</TableCell>
                    <TableCell>
                      {a.audit_type === 'INTERNAL'
                        ? t('governance.audits.type.INTERNAL')
                        : t('governance.audits.type.EXTERNAL')}
                    </TableCell>
                    <TableCell>{labelOf(t, AUDIT_STATUS_LABEL_KEY, a.status)}</TableCell>
                    <TableCell>
                      {Object.entries(a.finding_counts)
                        .map(([s, n]) =>
                          t('governance.audits.findingCount', {
                            count: String(n),
                            status: labelOf(t, FINDING_STATUS_LABEL_KEY, s).toLowerCase(),
                          }),
                        )
                        .join(', ') || t('governance.audits.none')}
                    </TableCell>
                    {mayUpdate ? (
                      <TableCell>
                        <AuditActions
                          id={a.id}
                          moves={(AUDIT_NEXT[a.status] ?? []).filter(
                            (m) => m.to !== 'CLOSED' || mayApprove,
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

      {mayCreateFinding && allAudits.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('governance.audits.addFinding')}</CardTitle>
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
          <CardTitle>{t('governance.audits.findings')}</CardTitle>
        </CardHeader>
        <CardContent>
          {!findings.data || findings.data.data.length === 0 ? (
            <EmptyState title={t('governance.audits.noFindings')}>
              {t('governance.audits.noFindingsBody')}
            </EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('governance.audits.col.finding')}</TableHead>
                  <TableHead>{t('governance.audits.col.audit')}</TableHead>
                  <TableHead>{t('governance.audits.col.severity')}</TableHead>
                  <TableHead>{t('governance.audits.col.status')}</TableHead>
                  <TableHead>{t('governance.audits.col.owner')}</TableHead>
                  <TableHead>{t('governance.audits.col.due')}</TableHead>
                  {mayUpdate ? <TableHead>{t('governance.audits.col.next')}</TableHead> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {findings.data.data.map((f) => (
                  <TableRow key={f.id} data-testid={`finding-${f.id}`}>
                    <TableCell className="font-medium">{f.title}</TableCell>
                    <TableCell>{(f.audit_id && auditTitles.get(f.audit_id)) ?? '–'}</TableCell>
                    <TableCell>{labelOf(t, SEVERITY_LABEL_KEY, f.severity)}</TableCell>
                    <TableCell>
                      <Badge variant={f.status === 'CLOSED' ? 'success' : 'secondary'}>
                        {labelOf(t, FINDING_STATUS_LABEL_KEY, f.status)}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {f.owner_user_id
                        ? (names.get(f.owner_user_id) ?? t('governance.audits.teamMember'))
                        : '–'}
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
                        {FINDING_EDITABLE(f.status) ? (
                          <FindingEdit
                            finding={f}
                            owners={[...names].map(([id, label]) => ({ id, label }))}
                          />
                        ) : null}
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
