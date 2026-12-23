import { cn } from '@dpdp/ui';

/**
 * The product logo. Decorative (alt=""): the product name is always written beside it. A plain <img>,
 * not next/image: the file is a small static PNG with nothing to optimise, and this way the component
 * renders the same from a server or a client component, with no client reference to load.
 */
export function LogoMark({ size, className }: { size: number; className?: string }) {
  return (
    <img
      src="/brand/dpdp-logo.png"
      alt=""
      width={size}
      height={size}
      decoding="async"
      className={cn('shrink-0', className)}
    />
  );
}
