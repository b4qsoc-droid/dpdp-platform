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
import { AccessDenied } from '@/components/access-denied';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { requireWorkspace } from '@/lib/session';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.plan') };
}

export default async function SubscriptionPage() {
  await requireWorkspace();
  const result = await api<Schemas['TenantSubscription']>('GET', '/api/v1/tenant/subscription');
  const sub = result.data;
  const t = await getT();
  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('nav.plan')}</h1>
        <p className="text-sm text-muted-foreground">{t('plan.intro')}</p>
      </div>
      {!sub ? (
        <AccessDenied what={t('plan.theDetails')} />
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardDescription>{t('plan.current')}</CardDescription>
              <CardTitle>{sub.plan?.name ?? t('dashboard.noPlan')}</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-1 text-sm">
              <p>
                {t('plan.status')}{' '}
                <Badge variant={sub.writable ? 'success' : 'warning'}>{sub.status}</Badge>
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
                        {u.metric === 'users'
                          ? t('plan.metricUsers')
                          : t('plan.metricApplications')}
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
                  {sub.entitlements
                    .filter((e) => e.feature_key.startsWith('module.'))
                    .map((e) => (
                      <TableRow key={e.feature_key}>
                        <TableCell>{e.feature_key.replace('module.', '')}</TableCell>
                        <TableCell>{e.enabled ? t('common.yes') : t('common.no')}</TableCell>
                        <TableCell>{e.source}</TableCell>
                      </TableRow>
                    ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
