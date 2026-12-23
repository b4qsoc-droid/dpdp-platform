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
  return { title: t('privacy.grievances.grievances') };
}

const STATUSES: Schemas['GrievanceStatus'][] = [
  'RECEIVED',
  'ASSIGNED',
  'IN_PROGRESS',
  'RESOLVED',
  'CLOSED',
];

export default async function GrievancesPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; overdue?: string; cursor?: string }>;
}) {
  const t = await getT();
  const q = await searchParams;
  const { membership } = await requireWorkspace();
  const qs = new URLSearchParams({ limit: '25' });
  for (const k of ['status', 'overdue', 'cursor'] as const) if (q[k]) qs.set(k, q[k]);
  const [list, members] = await Promise.all([
    api<Schemas['GrievanceList']>('GET', `/api/v1/grievances?${qs}`),
    memberOptions(),
  ]);
  const who = new Map(members.map((m) => [m.value, m.label.split(' (')[0]]));
  const filters = new URLSearchParams(
    Object.entries(q).filter(([k, v]) => k !== 'cursor' && v) as [string, string][],
  ).toString();

  return (
    <div className="grid gap-6">
      <PageHeader
        title={t('privacy.grievances.grievances')}
        intro="Complaints raised by Data Principals in the privacy centre, or logged by staff. Each has a due date set when it was received."
      >
        {roleMay(membership.role, 'create', 'grievances') ? (
          <Link
            href="/privacy/grievances/new"
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
          >
            {t('privacy.intake.newGrievance')}
          </Link>
        ) : null}
      </PageHeader>
      <form
        method="get"
        className="flex flex-wrap items-end gap-3"
        aria-label={t('privacy.grievances.filterGrievances')}
      >
        <Field id="g-status" label={t('privacy.grievances.status')}>
          <Select id="g-status" name="status" defaultValue={q.status ?? ''}>
            <option value="">{t('privacy.grievances.any')}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {humanize(s)}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="g-overdue" label={t('privacy.grievances.deadline')}>
          <Select id="g-overdue" name="overdue" defaultValue={q.overdue ?? ''}>
            <option value="">{t('privacy.grievances.any')}</option>
            <option value="true">{t('privacy.grievances.overdueOnly')}</option>
          </Select>
        </Field>
        <Button type="submit" variant="outline">
          {t('privacy.grievances.applyFilters')}
        </Button>
      </form>
      {!list.data ? (
        <LoadError result={list} what={t('consent.what.grievances')} />
      ) : list.data.data.length === 0 ? (
        <EmptyState title={t('privacy.grievances.noGrievancesMatch')}>
          {t('privacy.grievances.grievancesAppearHereWhenA')}
        </EmptyState>
      ) : (
        <Card>
          <CardContent className="pt-6">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('privacy.grievances.reference')}</TableHead>
                  <TableHead>{t('privacy.grievances.category')}</TableHead>
                  <TableHead>{t('privacy.grievances.status')}</TableHead>
                  <TableHead>{t('privacy.grievances.received')}</TableHead>
                  <TableHead>{t('privacy.grievances.due')}</TableHead>
                  <TableHead>{t('privacy.grievances.assignedTo')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody data-testid="grievance-rows">
                {list.data.data.map((g) => (
                  <TableRow key={g.id}>
                    <TableCell>
                      <Link className="text-primary underline" href={`/privacy/grievances/${g.id}`}>
                        {g.reference}
                      </Link>
                    </TableCell>
                    <TableCell>{humanize(g.category)}</TableCell>
                    <TableCell>
                      <Badge variant={statusVariant(g.status)}>{humanize(g.status)}</Badge>{' '}
                      {g.is_escalated ? (
                        <Badge variant="warning">{t('privacy.grievances.escalated')}</Badge>
                      ) : null}
                    </TableCell>
                    <TableCell>{formatDate(g.received_at)}</TableCell>
                    <TableCell>
                      {formatDate(g.due_at)}{' '}
                      {g.is_overdue ? (
                        <Badge variant="destructive">{t('privacy.grievances.overdue')}</Badge>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      {g.assignee_user_id
                        ? (who.get(g.assignee_user_id) ?? t('privacy.grievances.aMember'))
                        : t('privacy.grievances.unassigned')}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
      <MoreLink
        href={`/privacy/grievances${filters ? `?${filters}` : ''}`}
        cursor={list.data?.next_cursor}
      />
    </div>
  );
}
