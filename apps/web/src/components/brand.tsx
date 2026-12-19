'use client';

import Link from 'next/link';
import { useT } from '@/i18n/client';

export function Brand({ href = '/' }: { href?: string }) {
  const t = useT();
  return (
    <Link href={href} className="text-sm font-semibold tracking-tight">
      {t('app.name')}
    </Link>
  );
}
