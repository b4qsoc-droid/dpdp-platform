import type { Metadata } from 'next';
import { S } from '@/lib/portal-strings';
import { Me } from './me';

export const metadata: Metadata = { title: S.me.title };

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
