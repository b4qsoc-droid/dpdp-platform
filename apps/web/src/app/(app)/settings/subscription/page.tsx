import type { Schemas } from '@dpdp/shared-types';
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@dpdp/ui';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import {
  ENTITLEMENT_SOURCE_LABEL_KEY,
  MODULES_WITHOUT_SCREENS,
  PLAN_MODULE_LABEL_KEY,
  moduleOf,
} from '@/lib/plan-labels';
import { requireWorkspace } from '@/lib/session';
import { getT } from '@/i18n/server';
import { failPage } from '@/lib/page-status';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.plan') };
}

export default async function SubscriptionPage() {
  await requireWorkspace();
  const result = await api<Schemas['TenantSubscription']>('GET', '/api/v1/tenant/subscription');
  if (!result.data) failPage(result);
  const sub = result.data;
  const t = await getT();
  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('nav.plan')}</h1>
        <p className="text-sm text-muted-foreground">{t('plan.intro')}</p>
      </div>
      <>
        <Card>
          <CardHeader>
            <CardDescription>{t('plan.current')}</CardDescription>
            <CardTitle>{sub.plan?.name ?? t('dashboard.noPlan')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-1 text-sm">
            <p>
              {t('plan.status')}{' '}
              <Badge variant={sub.writable ? 'success' : 'warning'} data-testid="plan-page-status">
                {t(`labels.subscriptionStatus.${sub.status}`)}
              </Badge>
            </p>
            <p>{t('plan.started', { date: formatDate(sub.starts_at) })}</p>
            {sub.trial_ends_at ? (
              <p>{t('plan.trialEnds', { date: formatDate(sub.trial_ends_at) })}</p>
            ) : null}
            {sub.current_period_end ? (
              <p>{t('plan.paidUntil', { date: formatDate(sub.current_period_end) })}</p>
            ) : null}
            {!sub.writable ? <p className="text-muted-foreground">{t('plan.paused')}</p> : null}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t('plan.usage')}</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('plan.col.metric')}</TableHead>
                  <TableHead>{t('plan.col.used')}</TableHead>
                  <TableHead>{t('plan.col.limit')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sub.usage.map((u) => (
                  <TableRow key={u.metric}>
                    <TableCell>
                      {u.metric === 'users' ? t('plan.metricUsers') : t('plan.metricApplications')}
                    </TableCell>
                    <TableCell>{u.used}</TableCell>
                    <TableCell>{u.limit}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t('plan.modules')}</CardTitle>
            <CardDescription>{t('plan.modulesHint')}</CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('plan.col.feature')}</TableHead>
                  <TableHead>{t('plan.col.included')}</TableHead>
                  <TableHead>{t('plan.col.source')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sub.entitlements.flatMap((e) => {
                  const mod = moduleOf(e.feature_key);
                  if (!mod) return [];
                  const unbuilt = MODULES_WITHOUT_SCREENS.has(mod);
                  return [
                    <TableRow key={e.feature_key} data-testid={`plan-module-${mod}`}>
                      <TableCell>{t(PLAN_MODULE_LABEL_KEY[mod])}</TableCell>
                      <TableCell>
                        {unbuilt ? (
                          <Badge variant="outline">{t('plan.notAvailableYet')}</Badge>
                        ) : e.enabled ? (
                          t('common.yes')
                        ) : (
                          t('common.no')
                        )}
                      </TableCell>
                      <TableCell>
                        {unbuilt ? '–' : t(ENTITLEMENT_SOURCE_LABEL_KEY[e.source])}
                      </TableCell>
                    </TableRow>,
                  ];
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </>
    </div>
  );
}
