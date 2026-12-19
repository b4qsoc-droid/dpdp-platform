import type { Schemas } from '@dpdp/shared-types';
import {
  Badge,
  Card,
  CardContent,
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
import { ApplicabilityBadge, StatusBadge } from '@/components/compliance/badges';
import { api } from '@/lib/api';
import { loadCompliance, memberNames, STATUS_LABEL_KEY } from '@/lib/compliance';
import { formatDate } from '@/lib/format';
import { requireWorkspace } from '@/lib/session';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.controls') };
}

const STATUSES = Object.keys(STATUS_LABEL_KEY) as Array<Schemas['ControlStatus']>;

export default async function ControlsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  await requireWorkspace();
  const compliance = await loadCompliance();
  const t = await getT();
  if (compliance.state !== 'ready') return null;
  const { status } = await searchParams;
  const filter = STATUSES.find((s) => s === status);
  const [controls, names] = await Promise.all([
    api<Schemas['ComplianceControlPage']>(
      'GET',
      `/api/v1/controls?limit=100${filter ? `&status=${filter}` : ''}`,
    ),
    memberNames(),
  ]);
  if (!controls.data) return <AccessDenied what={t('controls.theControls')} />;
  const list = controls.data.data;

  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-2xl font-semibold">{t('compliance.tabs.controls')}</h1>
        <p className="text-sm text-muted-foreground">{t('controls.intro')}</p>
      </div>

      <div className="flex flex-wrap gap-2 text-sm" aria-label={t('controls.filterByStatus')}>
        <Link href="/compliance/controls">
          <Badge variant={filter ? 'outline' : 'default'}>{t('controls.all')}</Badge>
        </Link>
        {STATUSES.map((s) => (
          <Link key={s} href={`/compliance/controls?status=${s}`}>
            <Badge variant={filter === s ? 'default' : 'outline'}>{t(STATUS_LABEL_KEY[s])}</Badge>
          </Link>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>
            {t.plural('controls.count', list.length)}
            {controls.data.next_cursor ? ` ${t('common.first100')}` : ''}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {list.length === 0 ? (
            <EmptyState title={filter ? t('controls.noneWithStatus') : t('controls.noneYet')}>
              {filter ? null : t('controls.noneYetHint')}
            </EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('controls.col.control')}</TableHead>
                  <TableHead>{t('controls.col.rule6')}</TableHead>
                  <TableHead>{t('controls.col.applies')}</TableHead>
                  <TableHead>{t('controls.col.status')}</TableHead>
                  <TableHead>{t('controls.col.owner')}</TableHead>
                  <TableHead>{t('controls.col.due')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody data-testid="control-rows">
                {list.map((c) => (
                  <TableRow key={c.id} data-testid={`control-${c.code}`}>
                    <TableCell>
                      <Link
                        className="font-medium text-primary underline"
                        href={`/compliance/controls/${c.id}`}
                      >
                        {c.code}
                      </Link>
                      <div className="text-xs text-muted-foreground">
                        {c.title}
                        {' · '}
                        {c.is_mandatory
                          ? t('controls.mandatoryLower')
                          : t('controls.optionalLower')}
                      </div>
                    </TableCell>
                    <TableCell>{c.rule6_clause ?? '–'}</TableCell>
                    <TableCell>
                      <ApplicabilityBadge value={c.applicability} />
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={c.status} />
                    </TableCell>
                    <TableCell>
                      {c.owner_user_id
                        ? (names.get(c.owner_user_id) ?? t('common.aTeamMember'))
                        : t('common.unassigned')}
                    </TableCell>
                    <TableCell>{formatDate(c.due_at)}</TableCell>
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
