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
import { getT } from '@/i18n/server';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { RETENTION_TRIGGER_LABEL_KEY, labelOf, listAll } from '@/lib/governance';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { HoldForm } from './hold-form';
import { RuleForm } from './rule-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('governance.meta.retention') };
}

export default async function RetentionPage() {
  const { membership } = await requireWorkspace();
  const t = await getT();
  const [rules, holds] = await Promise.all([
    api<Schemas['RetentionRulePage']>('GET', '/api/v1/retention?limit=100'),
    api<Schemas['LegalHoldPage']>('GET', '/api/v1/legal-holds?limit=100'),
  ]);
  if (!rules.data) return <AccessDenied what={t('governance.retention.theRules')} />;
  const mayWrite = roleMay(membership.role, 'update', 'retention');
  const mayApprove = roleMay(membership.role, 'approve', 'retention');
  const assets = mayWrite ? await listAll<Schemas['DataAsset']>('/api/v1/data-assets') : [];

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('governance.retention.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('governance.retention.intro')}</p>
      </div>

      {mayWrite ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('governance.retention.newRule')}</CardTitle>
            <CardDescription>{t('governance.retention.newRuleHelp')}</CardDescription>
          </CardHeader>
          <CardContent>
            <RuleForm />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{t('governance.retention.rules')}</CardTitle>
        </CardHeader>
        <CardContent>
          {rules.data.data.length === 0 ? (
            <EmptyState title={t('governance.retention.noRules')}>
              {t('governance.retention.noRulesBody')}
            </EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('governance.retention.col.name')}</TableHead>
                  <TableHead>{t('governance.retention.col.trigger')}</TableHead>
                  <TableHead>{t('governance.retention.col.period')}</TableHead>
                  <TableHead>{t('governance.retention.col.legalBasis')}</TableHead>
                  <TableHead>{t('governance.retention.col.approval')}</TableHead>
                  <TableHead>{t('governance.retention.col.nextReview')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rules.data.data.map((r) => (
                  <TableRow key={r.id} data-testid={`rule-${r.id}`}>
                    <TableCell className="font-medium">{r.name}</TableCell>
                    <TableCell>{labelOf(t, RETENTION_TRIGGER_LABEL_KEY, r.trigger)}</TableCell>
                    <TableCell>
                      {r.retention_period_days
                        ? t('governance.retention.days', { days: String(r.retention_period_days) })
                        : '–'}
                    </TableCell>
                    <TableCell className="max-w-xs">{r.legal_basis}</TableCell>
                    <TableCell>
                      {r.approved_at ? (
                        <Badge variant="success">
                          {t('governance.retention.approvedOn', {
                            date: formatDate(r.approved_at),
                          })}
                        </Badge>
                      ) : (
                        <div className="grid gap-2">
                          <Badge variant="secondary">{t('governance.retention.notApproved')}</Badge>
                          {mayApprove ? (
                            <ActionButton
                              path={`/api/v1/retention/${r.id}/approve`}
                              label={t('governance.retention.approve')}
                              failure={t('governance.retention.approveFailed')}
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
            <CardTitle>{t('governance.retention.newHold')}</CardTitle>
            <CardDescription>{t('governance.retention.newHoldHelp')}</CardDescription>
          </CardHeader>
          <CardContent>
            <HoldForm assets={assets.map((a) => ({ id: a.id, label: a.name }))} />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{t('governance.retention.holds')}</CardTitle>
        </CardHeader>
        <CardContent>
          {!holds.data || holds.data.data.length === 0 ? (
            <EmptyState title={t('governance.retention.noHolds')}>
              {t('governance.retention.noHoldsBody')}
            </EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('governance.retention.col.name')}</TableHead>
                  <TableHead>{t('governance.retention.col.reason')}</TableHead>
                  <TableHead>{t('governance.retention.col.scope')}</TableHead>
                  <TableHead>{t('governance.retention.col.status')}</TableHead>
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
                          <Badge variant="warning">
                            {t('governance.retention.activeSince', {
                              date: formatDate(h.starts_at),
                            })}
                          </Badge>
                          {mayApprove ? (
                            <ActionButton
                              path={`/api/v1/legal-holds/${h.id}/release`}
                              label={t('governance.retention.release')}
                              failure={t('governance.retention.releaseFailed')}
                              confirm={t('governance.retention.releaseConfirm')}
                            />
                          ) : null}
                        </div>
                      ) : (
                        <Badge variant="secondary">
                          {t('governance.retention.released', { date: formatDate(h.released_at) })}
                        </Badge>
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
