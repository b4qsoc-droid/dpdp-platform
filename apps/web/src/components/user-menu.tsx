'use client';

import { ChevronDown, cn } from '@dpdp/ui';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useT } from '@/i18n/client';
import { SignOutButton } from '@/components/sign-out-button';

/**
 * The signed-in person: their email (and role, when given) on a button that opens a small panel with
 * sign-out. A disclosure, not an ARIA menu: Tab moves through it, Escape or a click outside closes it.
 */
export function UserMenu({
  email,
  badge,
  mobileFooter,
}: {
  email: string;
  badge?: ReactNode;
  /** Shown only on small screens, where the top bar has no room for it. */
  mobileFooter?: ReactNode;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        button.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const initial = email.trim().charAt(0).toLocaleUpperCase();
  return (
    <div className="relative" ref={root}>
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-2 rounded-lg px-1.5 py-1 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span
          aria-hidden="true"
          className="bg-brand-gradient inline-flex size-8 items-center justify-center rounded-full text-sm font-semibold text-white"
        >
          {initial}
        </span>
        <span className="sr-only max-w-48 truncate sm:not-sr-only" data-testid="signed-in-as">
          {email}
        </span>
        <span className="sr-only">{t('shell.account')}</span>
        <ChevronDown
          className={cn('size-4 transition-transform', open && 'rotate-180')}
          aria-hidden="true"
        />
      </button>
      <div
        id={panelId}
        hidden={!open}
        className="absolute right-0 z-50 mt-2 w-72 rounded-xl border bg-card p-3 text-sm shadow-lg"
      >
        <p className="truncate font-medium text-foreground">{email}</p>
        {badge ? <div className="mt-1.5">{badge}</div> : null}
        {mobileFooter ? <div className="mt-3 sm:hidden">{mobileFooter}</div> : null}
        <div className="mt-3 border-t pt-2">
          <SignOutButton className="w-full justify-start" />
        </div>
      </div>
    </div>
  );
}
