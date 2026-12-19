import 'server-only';
import type { Schemas } from '@dpdp/shared-types';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { api } from '@/lib/api';

/** The published centre for a slug, or the shared 404 (unknown and unpublished look identical). */
export const getCentre = cache(async (slug: string): Promise<Schemas['PublicPrivacyCentre']> => {
  if (!/^[a-z0-9-]{3,40}$/.test(slug)) notFound();
  const res = await api<Schemas['PublicPrivacyCentre']>(
    'GET',
    `/api/v1/public/privacy-centres/${slug}`,
  );
  if (!res.data) notFound();
  return res.data;
});
