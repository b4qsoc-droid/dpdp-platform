import type { Metadata } from 'next';
import { S } from '@/lib/portal-strings';
import { VerifyForm } from './verify-form';

export const metadata: Metadata = { title: S.verify.title };

export default async function VerifyPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ purpose?: string }>;
}) {
  const { slug } = await params;
  const { purpose } = await searchParams;
  const initial =
    purpose === 'privacy_request' || purpose === 'grievance' ? purpose : 'manage_consent';
  return (
    <div className="grid gap-4">
      <h1 className="text-2xl font-semibold">{S.verify.title}</h1>
      <VerifyForm slug={slug} initialPurpose={initial} />
    </div>
  );
}
