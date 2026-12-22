'use client';

import { cn } from '@dpdp/ui';
import Link from 'next/link';
import { useT } from '@/i18n/client';
import { LogoMark } from './logo-mark';

const SIZES = { sm: 36, lg: 64 } as const;

/**
 * Logo mark and product name. The mark is decorative (alt=""): the name beside it is the link text.
 * The source image is small, so it is only shown at 36 or 64 px. On dark surfaces it sits on a white
 * tile, because its navy strokes would disappear otherwise.
 */
export function Brand({
  href = '/',
  size = 'sm',
  className,
}: {
  href?: string;
  size?: keyof typeof SIZES;
  className?: string;
}) {
  const t = useT();
  const px = SIZES[size];
  return (
    <Link
      href={href}
      className={cn(
        'inline-flex items-center gap-2.5 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        className,
      )}
    >
      <span className="inline-flex shrink-0 items-center justify-center rounded-lg dark:bg-white dark:p-0.5">
        <LogoMark size={px} />
      </span>
      <span
        className={cn(
          'font-heading font-bold tracking-tight text-foreground',
          size === 'lg' ? 'text-2xl' : 'text-base',
        )}
      >
        {t('app.name')}
      </span>
    </Link>
  );
}
