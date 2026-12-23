import type { Schemas } from '@dpdp/shared-types';
import { Badge, Card, CardContent, CardHeader, CardTitle } from '@dpdp/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { NoticeBody } from '@/components/notice-body';
import { LoadError, PageHeader } from '@/components/consent/page-bits';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { humanize, statusVariant } from '@/lib/labels';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('consent.notices.noticeVersion') };
}

/** Read-only view of one stored version: how it was when approved, with its hash. */
export default async function NoticeVersionPage({
  params,
}: {
  params: Promise<{ id: string; versionId: string }>;
}) {
  const t = await getT();
  const { id, versionId } = await params;
  const res = await api<Schemas['NoticeVersion']>(
    'GET',
    `/api/v1/notices/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}`,
  );
  if (res.status === 404) notFound();
  if (!res.data) return <LoadError result={res} what={t('consent.what.noticeVersion')} />;
  const v = res.data;
  const purposes = await api<Schemas['PurposePage']>('GET', '/api/v1/purposes?limit=100');
  const names = new Map(
    (purposes.data?.data ?? []).flatMap((p) =>
      p.versions.map((pv) => [pv.id, `${pv.name} (v${pv.version})`] as const),
    ),
  );
  return (
    <div className="grid gap-6">
      <PageHeader title={v.title}>
        <Link href="/consent/notices" className="text-sm text-primary underline">
          {t('consent.notices.backToNotices')}
        </Link>
      </PageHeader>
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            {t('consent.notices.versionHeading', { version: v.version, locale: v.locale })}
            <Badge variant={statusVariant(v.status)}>{humanize(v.status)}</Badge>
          </CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2 text-sm">
          <p>
            {t('consent.notices.contentHash')}{' '}
            <code className="break-all text-xs" data-testid="content-hash">
              {v.content_hash ?? t('consent.notices.hashNotSet')}
            </code>
          </p>
          <p>
            {t('consent.notices.createdCreatedAt', { created_at: formatDateTime(v.created_at) })}
          </p>
          <p>
            {t('consent.notices.approvedApprovedAt', {
              approved_at: formatDateTime(v.approved_at),
            })}
          </p>
          <p>
            {t('consent.notices.publishedPublishedAt', {
              published_at: formatDateTime(v.published_at),
            })}
          </p>
          {v.superseded_at ? (
            <p>
              {t('consent.notices.supersededSupersededAt', {
                superseded_at: formatDateTime(v.superseded_at),
              })}
            </p>
          ) : null}
          <h2 className="mt-2 font-medium">{t('consent.notices.purposesListed')}</h2>
          <ul className="list-disc pl-5">
            {v.purposes.map((p) => (
              <li key={p.purpose_version_id}>
                {t('consent.notices.listedPurpose', {
                  purpose: names.get(p.purpose_version_id) ?? t('consent.notices.aPurposeVersion'),
                  kind: p.is_optional
                    ? t('consent.notices.listedOptional')
                    : t('consent.notices.listedRequired'),
                  order: p.display_order,
                })}
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t('consent.notices.content')}</CardTitle>
        </CardHeader>
        <CardContent>
          <NoticeBody content={v.content} />
        </CardContent>
      </Card>
    </div>
  );
}
