import { cva, type VariantProps } from 'class-variance-authority';
import type { HTMLAttributes } from 'react';
import { cn } from '../lib/cn';

/**
 * Status chips. Colour is never the only signal: the chip always carries its label.
 * - success / available: done, verified, in force
 * - warning / limited:   partly there, needs attention
 * - attention:           expired, overdue (peach)
 * - info:                in review, in progress
 * - destructive:         failed, rejected, errors (red is for these only)
 * - outline / planned:   not started, unknown, planned (grey outline)
 * - secondary:           neutral facts (a role, a count)
 */
const badgeVariants = cva(
  'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-primary text-primary-foreground',
        secondary: 'border-transparent bg-secondary text-secondary-foreground',
        outline: 'border-input text-muted-foreground',
        success: 'border-success/25 bg-success-soft text-success-foreground',
        warning: 'border-warning/30 bg-warning-soft text-warning-foreground',
        attention: 'border-attention/60 bg-attention-soft text-attention-foreground',
        info: 'border-info/25 bg-info-soft text-info-foreground',
        destructive: 'border-destructive/25 bg-destructive-soft text-destructive-text',
        available: 'border-success/25 bg-success-soft text-success-foreground',
        limited: 'border-warning/30 bg-warning-soft text-warning-foreground',
        planned: 'border-dashed border-input text-muted-foreground',
      },
    },
    defaultVariants: { variant: 'default' },
  },
);

export type BadgeVariant = NonNullable<VariantProps<typeof badgeVariants>['variant']>;

export function Badge({
  className,
  variant,
  dot = false,
  children,
  ...props
}: HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badgeVariants> & { dot?: boolean }) {
  return (
    <span className={cn(badgeVariants({ variant }), className)} {...props}>
      {dot ? (
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
      ) : null}
      {children}
    </span>
  );
}

/** A Badge with a leading dot: the form used for statuses (Available / Limited / Planned, …). */
export function StatusChip(props: Parameters<typeof Badge>[0]) {
  return <Badge dot {...props} />;
}
