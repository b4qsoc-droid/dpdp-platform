import { getT } from '@/i18n/server';
import type { Metadata } from 'next';
import { VerifyForm } from './verify-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('portal.verify.title') };
}

export default async function VerifyPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ purpose?: string }>;
}) {
  const t = await getT();
  const { slug } = await params;
  const { purpose } = await searchParams;
  const initial =
    purpose === 'privacy_request' || purpose === 'grievance' ? purpose : 'manage_consent';
  return (
    <div className="grid gap-4">
      <h1 className="text-2xl font-semibold">{t('portal.verify.title')}</h1>
      <VerifyForm slug={slug} initialPurpose={initial} />
    </div>
  );
}
