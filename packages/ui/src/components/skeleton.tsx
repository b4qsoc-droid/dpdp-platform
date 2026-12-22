import type { HTMLAttributes } from 'react';
import { cn } from '../lib/cn';

/** A placeholder block while content loads. Decorative: say "loading" once, in text, nearby. */
export function Skeleton({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden="true"
      className={cn('animate-pulse rounded-md bg-muted dark:bg-border/70', className)}
      {...props}
    />
  );
}
