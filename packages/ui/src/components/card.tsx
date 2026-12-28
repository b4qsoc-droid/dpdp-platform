import type { HTMLAttributes } from 'react';
import { cn } from '../lib/cn';

/**
 * `min-w-0`: a card is often a grid or flex item, whose default minimum width is its content's. Without it
 * a wide table inside stretches the whole page on a phone; with it the table scrolls inside its card.
 */
export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'min-w-0 rounded-xl border bg-card text-card-foreground shadow-card',
        className,
      )}
      {...props}
    />
  );
}
export function CardHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex flex-col gap-1.5 p-5 pb-3 sm:px-6', className)} {...props} />;
}
export function CardTitle({ className, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h2
      className={cn('font-heading text-base leading-snug font-semibold text-foreground', className)}
      {...props}
    />
  );
}
export function CardDescription({ className, ...props }: HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn('text-sm text-muted-foreground', className)} {...props} />;
}
export function CardContent({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('p-5 pt-2 sm:px-6', className)} {...props} />;
}
