import type { Schemas } from '@dpdp/shared-types';
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
} from '@dpdp/ui';
import type { Metadata } from 'next';
import { AccessDenied } from '@/components/access-denied';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { GrantActions } from './grant-actions';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.supportAccess') };
}

export default async function SupportAccessPage() {
  const { membership } = await requireWorkspace();
  const result = await api<Schemas['SupportAccessGrantPage']>(
    'GET',
    '/api/v1/tenant/support-access?limit=50',
  );
  const mayDecide = roleMay(membership.role, 'manage', 'tenant_admin');
  const t = await getT();
  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('nav.supportAccess')}</h1>
        <p className="text-sm text-muted-foreground">{t('support.intro')}</p>
      </div>
      {!result.data ? (
        <AccessDenied what={t('support.theRequests')} />
      ) : result.data.data.length === 0 ? (
        <EmptyState title={t('support.none')}>{t('support.noneHint')}</EmptyState>
      ) : (
        <ul className="grid gap-3" data-testid="grants">
          {result.data.data.map((g) => (
            <li key={g.id}>
              <Card>
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle>
                      {t('support.requestFrom', { date: formatDateTime(g.requested_at) })}
                    </CardTitle>
                    <Badge variant={g.status === 'APPROVED' ? 'success' : 'secondary'}>
                      {g.status}
                    </Badge>
                  </div>
                  <CardDescription>
                    {t('support.askedFor', {
                      minutes: g.requested_duration_minutes,
                      reason: g.reason,
                    })}
                  </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-2 text-sm">
                  {g.status === 'APPROVED' ? (
                    <p>
                      {t('support.window', {
                        from: formatDateTime(g.starts_at),
                        to: formatDateTime(g.expires_at),
                      })}{' '}
                      {g.allow_write ? t('support.mayWrite') : t('support.readOnly')}
                    </p>
                  ) : null}
                  {mayDecide ? <GrantActions id={g.id} status={g.status} /> : null}
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
