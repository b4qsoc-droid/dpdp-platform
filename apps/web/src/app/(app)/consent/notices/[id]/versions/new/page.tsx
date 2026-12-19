import type { Schemas } from '@dpdp/shared-types';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { LoadError, PageHeader } from '@/components/consent/page-bits';
import { api } from '@/lib/api';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { AccessDenied } from '@/components/access-denied';
import { VersionEditor } from './version-editor';

export const metadata: Metadata = { title: 'New notice version' };

export default async function NewVersionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { membership } = await requireWorkspace();
  if (!roleMay(membership.role, 'create', 'notices')) {
    return (
      <div className="grid gap-4">
        <PageHeader title="New notice version" />
        <AccessDenied what="notice drafting" />
      </div>
    );
  }
  const [purposes, notices] = await Promise.all([
    api<Schemas['PurposePage']>('GET', '/api/v1/purposes?limit=100'),
    api<Schemas['NoticePage']>('GET', '/api/v1/notices?limit=100'),
  ]);
  if (!purposes.data) return <LoadError result={purposes} what="Purposes" />;
  if (!notices.data) return <LoadError result={notices} what="Notices" />;
  const notice = notices.data.data.find((n) => n.id === id);
  if (!notice) redirect('/consent/notices');
  const options = purposes.data.data
    .filter((p) => p.status === 'ACTIVE')
    .flatMap((p) =>
      p.versions
        .filter((v) => v.status === 'APPROVED')
        .map((v) => ({ id: v.id, label: `${v.name} (v${v.version}, ${p.key})` })),
    );
  return (
    <div className="grid gap-4">
      <PageHeader
        title={`New version of “${notice.name}”`}
        intro="Write structured sections. Only approved purpose versions can be listed. Nothing is pre-selected for the person reading it."
      />
      <VersionEditor noticeId={id} purposes={options} />
    </div>
  );
}
