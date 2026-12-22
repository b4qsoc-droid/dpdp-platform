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
import { LoadError, MoreLink, PageHeader } from '@/components/consent/page-bits';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { humanize } from '@/lib/labels';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { getT } from '@/i18n/server';
import { ChainCheck, LedgerLookup } from './ledger-lookup';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('consent.ledger.title') };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function LedgerPage({
  searchParams,
}: {
  searchParams: Promise<{ subject?: string; cursor?: string }>;
}) {
  const t = await getT();
  const { subject, cursor } = await searchParams;
  const { membership } = await requireWorkspace();
  if (!roleMay(membership.role, 'read', 'consent')) {
    return (
      <div className="grid gap-4">
        <PageHeader title={t('consent.ledger.title')} />
        <AccessDenied what={t('consent.what.consent')} />
      </div>
    );
  }
  const events =
    subject && UUID.test(subject)
      ? await api<Schemas['ConsentLedgerEventPage']>(
          'GET',
          `/api/v1/consent/subjects/${subject}/events?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        )
      : null;
  return (
    <div className="grid gap-6">
      <PageHeader title={t('consent.ledger.title')} intro={t('consent.ledger.intro')} />
      <Card>
        <CardHeader>
          <CardTitle>{t('consent.ledger.findSubject')}</CardTitle>
          <CardDescription>{t('consent.ledger.findSubjectHint')}</CardDescription>
        </CardHeader>
        <CardContent>
          <LedgerLookup />
        </CardContent>
      </Card>
      {events === null ? null : !events.data ? (
        <LoadError result={events} what={t('consent.what.ledger')} />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>{t('consent.ledger.eventsOf')}</CardTitle>
            <CardDescription>
              <code className="text-xs">{subject}</code>
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <ChainCheck subjectId={subject!} />
            {events.data.data.length === 0 ? (
              <EmptyState title={t('consent.ledger.noEvents')} />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('consent.ledger.col.seq')}</TableHead>
                    <TableHead>{t('consent.ledger.col.decision')}</TableHead>
                    <TableHead>{t('consent.ledger.col.source')}</TableHead>
                    <TableHead>{t('consent.ledger.col.recorded')}</TableHead>
                    <TableHead>{t('consent.ledger.col.purpose')}</TableHead>
                    <TableHead>{t('consent.ledger.col.hash')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {events.data.data.map((e) => (
                    <TableRow key={e.id}>
                      <TableCell>{e.seq}</TableCell>
                      <TableCell>
                        <Badge>{humanize(e.decision)}</Badge>
                      </TableCell>
                      <TableCell>{humanize(e.source)}</TableCell>
                      <TableCell>{formatDateTime(e.recorded_at)}</TableCell>
                      <TableCell>
                        <code className="text-xs">{e.purpose_id.slice(0, 8)}</code>
                      </TableCell>
                      <TableCell>
                        <code className="text-xs">{e.hash.slice(0, 12)}…</code>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            <MoreLink
              href={`/consent/ledger?subject=${subject}`}
              cursor={events.data.next_cursor}
            />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
