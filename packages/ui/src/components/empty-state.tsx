import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

/**
 * Says what is empty and, importantly, why: "nothing yet" and "not built yet" are different
 * statements and must never be mixed up (CLAUDE.md rule 1).
 */
export function EmptyState({
  title,
  children,
  className,
}: {
  title: string;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground',
        className,
      )}
    >
      <p className="font-medium text-foreground">{title}</p>
      {children ? <div className="mt-1">{children}</div> : null}
    </div>
  );
}
