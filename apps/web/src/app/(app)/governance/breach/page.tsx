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
import { getT } from '@/i18n/server';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import {
  INCIDENT_STATUS_LABEL_KEY,
  SEVERITY_LABEL_KEY,
  cursorParam,
  labelOf,
} from '@/lib/governance';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { ReportForm } from './report-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('governance.meta.breach') };
}

const PAGE = 25;

export default async function BreachPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const { membership } = await requireWorkspace();
  const t = await getT();
  const cursor = cursorParam((await searchParams).cursor);
  const incidents = await api<Schemas['IncidentPage']>(
    'GET',
    `/api/v1/incidents?limit=${PAGE}${cursor ? `&cursor=${cursor}` : ''}`,
  );
  if (!incidents.data) return <AccessDenied what={t('governance.breach.theIncidents')} />;
  const list = incidents.data.data;
  const mayCreate = roleMay(membership.role, 'create', 'incidents');

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('governance.breach.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('governance.breach.intro')}</p>
      </div>

      {mayCreate ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('governance.breach.reportTitle')}</CardTitle>
            <CardDescription>{t('governance.breach.reportHelp')}</CardDescription>
          </CardHeader>
          <CardContent>
            <ReportForm />
          </CardContent>
        </Card>
      ) : null}

      {list.length === 0 ? (
        <EmptyState title={t('governance.breach.emptyTitle')}>
          {t('governance.breach.emptyBody')}
        </EmptyState>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>{t('governance.breach.list')}</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('governance.breach.col.reference')}</TableHead>
                  <TableHead>{t('governance.breach.col.title')}</TableHead>
                  <TableHead>{t('governance.breach.col.status')}</TableHead>
                  <TableHead>{t('governance.breach.col.severity')}</TableHead>
                  <TableHead>{t('governance.breach.col.awareAt')}</TableHead>
                  <TableHead>{t('governance.breach.col.reportDue')}</TableHead>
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
                        {labelOf(t, INCIDENT_STATUS_LABEL_KEY, i.status)}
                      </Badge>
                    </TableCell>
                    <TableCell>{labelOf(t, SEVERITY_LABEL_KEY, i.severity)}</TableCell>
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
                  {t('governance.nextPage')}
                </Link>
              </p>
            ) : null}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
