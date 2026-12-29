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
  buttonVariants,
} from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton, ApiForm } from '@/components/consent/api-controls';
import { LoadError, MoreLink, PageHeader } from '@/components/consent/page-bits';
import { api } from '@/lib/api';
import { channelLabel, formatDateTime } from '@/lib/format';
import { humanize, statusVariant } from '@/lib/labels';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('consent.notices.notices') };
}

const CHANNELS: Schemas['NoticeChannel'][] = [
  'WEB',
  'MOBILE_APP',
  'EMAIL',
  'SMS',
  'PAPER',
  'IN_PERSON',
  'OTHER',
];

export default async function NoticesPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const t = await getT();
  const { cursor } = await searchParams;
  const { membership } = await requireWorkspace();
  const list = await api<Schemas['NoticePage']>(
    'GET',
    `/api/v1/notices?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
  );
  if (!list.data) {
    return (
      <div className="grid gap-4">
        <PageHeader title={t('consent.notices.notices')} />
        <LoadError result={list} what={t('consent.what.notices')} />
      </div>
    );
  }
  const apps = await api<Schemas['ApplicationPage']>('GET', '/api/v1/applications?limit=100');
  const mayCreate = roleMay(membership.role, 'create', 'notices');
  const mayApprove = roleMay(membership.role, 'approve', 'notices');

  return (
    <div className="grid gap-6">
      <PageHeader
        title={t('consent.notices.notices')}
        intro="What you tell people before you ask for consent. A version is drafted, approved, then published; a published version never changes, a new version replaces it."
      />
      {mayCreate ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('consent.notices.createANotice')}</CardTitle>
          </CardHeader>
          <CardContent>
            <ApiForm
              path="/api/v1/notices"
              submit="Create notice"
              success="Notice created. Add its first version."
              fields={[
                {
                  name: 'name',
                  label: t('consent.notices.name'),
                  required: true,
                  minLength: 2,
                  maxLength: 160,
                },
                {
                  name: 'channel',
                  label: t('consent.notices.channel'),
                  type: 'select',
                  defaultValue: 'WEB',
                  options: CHANNELS.map((c) => ({ value: c, label: channelLabel(t, c) })),
                },
                ...(apps.data && apps.data.data.length > 0
                  ? [
                      {
                        name: 'application_id',
                        label: t('consent.notices.applicationOptional'),
                        type: 'select' as const,
                        options: [
                          { value: '', label: t('consent.notices.none') },
                          ...apps.data.data.map((a) => ({ value: a.id, label: a.name })),
                        ],
                      },
                    ]
                  : []),
              ]}
            />
          </CardContent>
        </Card>
      ) : null}

      {list.data.data.length === 0 ? (
        <EmptyState title={t('consent.notices.noNoticesYet')}>
          {t('consent.notices.createOneThenAddA')}
        </EmptyState>
      ) : null}

      {list.data.data.map((n) => (
        <Card key={n.id} data-testid={`notice-${n.name}`}>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2">
              {n.name}
              <Badge variant="outline">{channelLabel(t, n.channel)}</Badge>
              {n.is_legacy_notice ? (
                <Badge variant="secondary">{t('consent.notices.legacy')}</Badge>
              ) : null}
            </CardTitle>
            <CardDescription>
              {mayCreate ? (
                <Link
                  href={`/consent/notices/${n.id}/versions/new`}
                  className={buttonVariants({ variant: 'outline', size: 'sm' })}
                >
                  {t('consent.notices.newVersion')}
                </Link>
              ) : null}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {n.versions.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('consent.notices.noVersionsYet')}</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('consent.notices.locale')}</TableHead>
                    <TableHead>{t('consent.notices.version')}</TableHead>
                    <TableHead>{t('consent.notices.title')}</TableHead>
                    <TableHead>{t('consent.notices.status')}</TableHead>
                    <TableHead>{t('consent.notices.hash')}</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {n.versions.map((v) => (
                    <TableRow key={v.id}>
                      <TableCell>{v.locale}</TableCell>
                      <TableCell>{t('consent.notices.vVersion', { version: v.version })}</TableCell>
                      <TableCell>
                        <Link
                          className="text-primary underline"
                          href={`/consent/notices/${n.id}/versions/${v.id}`}
                        >
                          {v.title}
                        </Link>
                      </TableCell>
                      <TableCell>
                        <Badge variant={statusVariant(v.status)}>{humanize(v.status)}</Badge>
                        <div className="text-xs text-muted-foreground">
                          {formatDateTime(v.published_at ?? v.approved_at ?? v.created_at)}
                        </div>
                      </TableCell>
                      <TableCell>
                        <code className="text-xs" title={v.content_hash ?? undefined}>
                          {v.content_hash ? v.content_hash.slice(0, 12) : '–'}
                        </code>
                      </TableCell>
                      <TableCell>
                        <div className="grid justify-items-end gap-2">
                          {v.status === 'DRAFT' && mayApprove ? (
                            <ActionButton
                              path={`/api/v1/notice-versions/${v.id}/approve`}
                              submit="Approve"
                              variant="outline"
                              success="Approved. The content is now fixed."
                              testId={`approve-${n.name}-${v.locale}-v${v.version}`}
                            />
                          ) : null}
                          {v.status === 'APPROVED' && mayApprove ? (
                            <ActionButton
                              path={`/api/v1/notices/${n.id}/publish`}
                              fixed={{ notice_version_id: v.id }}
                              submit="Publish"
                              confirm="Publish this version? It replaces the published version of the same language."
                              success="Published."
                              testId={`publish-${n.name}-${v.locale}-v${v.version}`}
                            />
                          ) : null}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      ))}
      <MoreLink href="/consent/notices" cursor={list.data.next_cursor} />
    </div>
  );
}
