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

export const metadata: Metadata = { title: 'Notice version' };

/** Read-only view of one stored version: how it was when approved, with its hash. */
export default async function NoticeVersionPage({
  params,
}: {
  params: Promise<{ id: string; versionId: string }>;
}) {
  const { id, versionId } = await params;
  const res = await api<Schemas['NoticeVersion']>(
    'GET',
    `/api/v1/notices/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}`,
  );
  if (res.status === 404) notFound();
  if (!res.data) return <LoadError result={res} what="This notice version" />;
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
          Back to notices
        </Link>
      </PageHeader>
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            Version {v.version} · {v.locale}
            <Badge variant={statusVariant(v.status)}>{humanize(v.status)}</Badge>
          </CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2 text-sm">
          <p>
            Content hash:{' '}
            <code className="break-all text-xs" data-testid="content-hash">
              {v.content_hash ?? 'not set until approval'}
            </code>
          </p>
          <p>Created {formatDateTime(v.created_at)}</p>
          <p>Approved {formatDateTime(v.approved_at)}</p>
          <p>Published {formatDateTime(v.published_at)}</p>
          {v.superseded_at ? <p>Superseded {formatDateTime(v.superseded_at)}</p> : null}
          <h2 className="mt-2 font-medium">Purposes listed</h2>
          <ul className="list-disc pl-5">
            {v.purposes.map((p) => (
              <li key={p.purpose_version_id}>
                {names.get(p.purpose_version_id) ?? 'A purpose version'} ·{' '}
                {p.is_optional ? 'optional' : 'required'} · order {p.display_order}
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Content</CardTitle>
        </CardHeader>
        <CardContent>
          <NoticeBody content={v.content} />
        </CardContent>
      </Card>
    </div>
  );
}
