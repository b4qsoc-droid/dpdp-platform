import { cva, type VariantProps } from 'class-variance-authority';
import type { HTMLAttributes } from 'react';
import { CircleAlert, CircleCheck, Info, TriangleAlert } from 'lucide-react';
import { cn } from '../lib/cn';

const alertVariants = cva('flex gap-3 rounded-lg border p-3.5 text-sm', {
  variants: {
    variant: {
      default: 'bg-card text-body',
      info: 'border-info/30 bg-info-soft text-body',
      success: 'border-success/30 bg-success-soft text-body',
      warning: 'border-warning/40 bg-warning-soft text-body',
      destructive:
        'border-destructive/40 bg-destructive-soft text-destructive-text [&_.text-muted-foreground]:text-destructive-text',
    },
  },
  defaultVariants: { variant: 'default' },
});

const ICONS = {
  default: null,
  info: { Icon: Info, className: 'text-info-foreground' },
  success: { Icon: CircleCheck, className: 'text-success-foreground' },
  warning: { Icon: TriangleAlert, className: 'text-warning-foreground' },
  destructive: { Icon: CircleAlert, className: 'text-destructive-text' },
} as const;

/** Errors use role="alert"; everything else is a polite status message. */
export function Alert({
  className,
  variant,
  children,
  ...props
}: HTMLAttributes<HTMLDivElement> & VariantProps<typeof alertVariants>) {
  const icon = ICONS[variant ?? 'default'];
  return (
    <div
      role={variant === 'destructive' ? 'alert' : 'status'}
      className={cn(alertVariants({ variant }), className)}
      {...props}
    >
      {icon ? (
        <icon.Icon className={cn('mt-0.5 size-4 shrink-0', icon.className)} aria-hidden="true" />
      ) : null}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
