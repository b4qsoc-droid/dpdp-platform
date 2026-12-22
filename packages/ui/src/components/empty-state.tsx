import type { ReactNode } from 'react';
import { Inbox } from 'lucide-react';
import { cn } from '../lib/cn';

/**
 * Says what is empty and, importantly, why: "nothing yet" and "not built yet" are different
 * statements and must never be mixed up (CLAUDE.md rule 1). `action` is the next step, when there is
 * one the visitor may take (a link or button the page already offers).
 */
export function EmptyState({
  title,
  children,
  icon,
  action,
  className,
}: {
  title: string;
  children?: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex flex-col items-center rounded-xl border border-dashed bg-muted/40 px-6 py-8 text-center text-sm text-muted-foreground',
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="mb-3 inline-flex size-10 items-center justify-center rounded-full bg-secondary text-secondary-foreground [&_svg]:size-5"
      >
        {icon ?? <Inbox />}
      </span>
      <p className="font-medium text-foreground">{title}</p>
      {children ? <div className="mt-1 max-w-prose">{children}</div> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}
