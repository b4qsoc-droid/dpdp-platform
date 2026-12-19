import { getT } from '@/i18n/server';
import type { Schemas } from '@dpdp/shared-types';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { NoticeBody } from '@/components/notice-body';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { getCentre } from '../../centre';

/** The SDK's notice_url: the stored structured content, rendered as React elements (never as HTML). */
export default async function PortalNotice({
  params,
}: {
  params: Promise<{ slug: string; noticeVersionId: string }>;
}) {
  const t = await getT();
  const { slug, noticeVersionId } = await params;
  await getCentre(slug);
  if (!/^[0-9a-f-]{36}$/i.test(noticeVersionId)) notFound();
  const res = await api<Schemas['PublicNoticeVersion']>(
    'GET',
    `/api/v1/public/privacy-centres/${slug}/notices/${noticeVersionId}`,
  );
  if (!res.data) notFound();
  const n = res.data;
  return (
    <article className="grid gap-4">
      <Link href={`/p/${slug}`} className="text-sm text-primary underline">
        {t('portal.notice.back')}
      </Link>
      <h1 className="text-2xl font-semibold" data-testid="notice-title">
        {n.title}
      </h1>
      <p className="text-xs text-muted-foreground">
        {n.published_at ? t('portal.notice.published', { date: formatDate(n.published_at) }) : null}
      </p>
      <NoticeBody content={n.content} />
    </article>
  );
}
