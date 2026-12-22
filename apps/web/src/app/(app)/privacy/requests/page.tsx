import type { Schemas } from '@dpdp/shared-types';
import {
  Badge,
  Button,
  buttonVariants,
  Card,
  CardContent,
  EmptyState,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Field } from '@/components/field';
import { LoadError, MoreLink, PageHeader } from '@/components/consent/page-bits';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { humanize, statusVariant } from '@/lib/labels';
import { memberOptions } from '@/lib/people';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('privacy.requests.rightsRequests') };
}

const STATUSES: Schemas['PrivacyRequestStatus'][] = [
  'RECEIVED',
  'IDENTITY_PENDING',
  'VERIFIED',
  'ASSIGNED',
  'IN_PROGRESS',
  'ACTION_APPROVED',
  'REFUSED',
  'RESPONDED',
  'CLOSED',
];
const TYPES: Schemas['PrivacyRequestType'][] = [
  'ACCESS',
  'CORRECTION',
  'COMPLETION',
  'UPDATING',
  'ERASURE',
  'NOMINATION',
];

export default async function RequestsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; type?: string; overdue?: string; cursor?: string }>;
}) {
  const t = await getT();
  const q = await searchParams;
  const { membership } = await requireWorkspace();
  const qs = new URLSearchParams({ limit: '25' });
  for (const k of ['status', 'type', 'overdue', 'cursor'] as const) {
    if (q[k]) qs.set(k, q[k]);
  }
  const [list, members] = await Promise.all([
    api<Schemas['PrivacyRequestList']>('GET', `/api/v1/privacy-requests?${qs}`),
    memberOptions(),
  ]);
  const who = new Map(members.map((m) => [m.value, m.label.split(' (')[0]]));
  const filters = new URLSearchParams(
    Object.entries(q).filter(([k, v]) => k !== 'cursor' && v) as [string, string][],
  ).toString();

  return (
    <div className="grid gap-6">
      <PageHeader
        title={t('privacy.requests.rightsRequests')}
        intro={
          membership.role === 'DEPARTMENT_OWNER'
            ? t('privacy.requests.youSeeOnlyRequestsAssigned')
            : t('privacy.requests.requestsFromDataPrincipalsAccess')
        }
      >
        {roleMay(membership.role, 'create', 'privacy_requests') ? (
          <Link
            href="/privacy/requests/new"
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
          >
            {t('privacy.intake.newRequest')}
          </Link>
        ) : null}
      </PageHeader>
      <form
        method="get"
        className="flex flex-wrap items-end gap-3"
        aria-label={t('privacy.requests.filterRequests')}
      >
        <Field id="f-status" label={t('privacy.requests.status')}>
          <Select id="f-status" name="status" defaultValue={q.status ?? ''}>
            <option value="">{t('privacy.requests.any')}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {humanize(s)}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="f-type" label={t('privacy.requests.type')}>
          <Select id="f-type" name="type" defaultValue={q.type ?? ''}>
            <option value="">{t('privacy.requests.any')}</option>
            {TYPES.map((s) => (
              <option key={s} value={s}>
                {humanize(s)}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="f-overdue" label={t('privacy.requests.deadline')}>
          <Select id="f-overdue" name="overdue" defaultValue={q.overdue ?? ''}>
            <option value="">{t('privacy.requests.any')}</option>
            <option value="true">{t('privacy.requests.overdueOnly')}</option>
          </Select>
        </Field>
        <Button type="submit" variant="outline">
          {t('privacy.requests.applyFilters')}
        </Button>
      </form>

      {!list.data ? (
        <LoadError result={list} what={t('consent.what.requests')} />
      ) : list.data.data.length === 0 ? (
        <EmptyState title={t('privacy.requests.noRequestsMatch')}>
          {t('privacy.requests.requestsAppearHereWhenA')}
        </EmptyState>
      ) : (
        <Card>
          <CardContent className="pt-6">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('privacy.requests.reference')}</TableHead>
                  <TableHead>{t('privacy.requests.type')}</TableHead>
                  <TableHead>{t('privacy.requests.status')}</TableHead>
                  <TableHead>{t('privacy.requests.received')}</TableHead>
                  <TableHead>{t('privacy.requests.due')}</TableHead>
                  <TableHead>{t('privacy.requests.assignedTo')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody data-testid="request-rows">
                {list.data.data.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell>
                      <Link className="text-primary underline" href={`/privacy/requests/${r.id}`}>
                        {r.reference}
                      </Link>
                    </TableCell>
                    <TableCell>{humanize(r.type)}</TableCell>
                    <TableCell>
                      <Badge variant={statusVariant(r.status)}>{humanize(r.status)}</Badge>{' '}
                      {r.is_escalated ? (
                        <Badge variant="warning">{t('privacy.requests.escalated')}</Badge>
                      ) : null}
                    </TableCell>
                    <TableCell>{formatDate(r.received_at)}</TableCell>
                    <TableCell>
                      {r.sla_configured
                        ? formatDate(r.due_at)
                        : t('privacy.requests.noDeadlineSet')}{' '}
                      {r.is_overdue ? (
                        <Badge variant="destructive">{t('privacy.requests.overdue')}</Badge>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      {r.assignee_user_id
                        ? (who.get(r.assignee_user_id) ?? t('privacy.requests.aMember'))
                        : t('privacy.requests.unassigned')}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
      <MoreLink
        href={`/privacy/requests${filters ? `?${filters}` : ''}`}
        cursor={list.data?.next_cursor}
      />
    </div>
  );
}
