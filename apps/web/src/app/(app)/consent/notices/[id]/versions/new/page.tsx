import type { Schemas } from '@dpdp/shared-types';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { LoadError, PageHeader } from '@/components/consent/page-bits';
import { api } from '@/lib/api';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { AccessDenied } from '@/components/access-denied';
import { VersionEditor } from './version-editor';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('consent.notices.newNoticeVersion') };
}

export default async function NewVersionPage({ params }: { params: Promise<{ id: string }> }) {
  const t = await getT();
  const { id } = await params;
  const { membership } = await requireWorkspace();
  if (!roleMay(membership.role, 'create', 'notices')) {
    return (
      <div className="grid gap-4">
        <PageHeader title={t('consent.notices.newNoticeVersion')} />
        <AccessDenied what={t('consent.what.noticeDrafting')} />
      </div>
    );
  }
  const [purposes, notices] = await Promise.all([
    api<Schemas['PurposePage']>('GET', '/api/v1/purposes?limit=100'),
    api<Schemas['NoticePage']>('GET', '/api/v1/notices?limit=100'),
  ]);
  if (!purposes.data) return <LoadError result={purposes} what={t('consent.what.purposes')} />;
  if (!notices.data) return <LoadError result={notices} what={t('consent.what.notices')} />;
  const notice = notices.data.data.find((n) => n.id === id);
  if (!notice) redirect('/consent/notices');
  const options = purposes.data.data
    .filter((p) => p.status === 'ACTIVE')
    .flatMap((p) =>
      p.versions
        .filter((v) => v.status === 'APPROVED')
        .map((v) => ({
          id: v.id,
          label: t('consent.notices.purposeOption', {
            name: v.name,
            version: v.version,
            key: p.key,
          }),
        })),
    );
  return (
    <div className="grid gap-4">
      <PageHeader
        title={t('consent.notices.newVersionOf', { name: notice.name })}
        intro="Write structured sections. Only approved purpose versions can be listed. Nothing is pre-selected for the person reading it."
      />
      <VersionEditor noticeId={id} purposes={options} />
    </div>
  );
}
