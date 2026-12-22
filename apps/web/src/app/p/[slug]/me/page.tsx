import { getT } from '@/i18n/server';
import type { Metadata } from 'next';
import { Me } from './me';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('portal.me.title') };
}

export default async function MePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const { slug } = await params;
  const { tab } = await searchParams;
  return <Me slug={slug} tab={tab === 'requests' || tab === 'grievances' ? tab : 'consents'} />;
}
