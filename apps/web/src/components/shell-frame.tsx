'use client';

import {
  AppWindow,
  BookOpen,
  ChartColumn,
  ClipboardCheck,
  Code,
  CreditCard,
  FileText,
  House,
  Inbox,
  Languages,
  LifeBuoy,
  Menu,
  MessageSquareWarning,
  Scale,
  ScrollText,
  Shield,
  ShieldCheck,
  Target,
  Upload,
  Users,
  Webhook,
  X,
  cn,
  type LucideIcon,
} from '@dpdp/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { useT } from '@/i18n/client';

/** Icon names the server may send (components cannot cross the server/client boundary). */
export const NAV_ICONS = {
  home: House,
  compliance: ClipboardCheck,
  reports: ChartColumn,
  governance: Scale,
  documents: FileText,
  applications: AppWindow,
  purposes: Target,
  notices: ScrollText,
  ledger: BookOpen,
  imports: Upload,
  developers: Code,
  privacyCentre: ShieldCheck,
  requests: Inbox,
  grievances: MessageSquareWarning,
  webhooks: Webhook,
  team: Users,
  languages: Languages,
  plan: CreditCard,
  supportAccess: LifeBuoy,
  admin: Shield,
} satisfies Record<string, LucideIcon>;

export type NavIcon = keyof typeof NAV_ICONS;
export interface ShellNavGroup {
  label: string | null;
  items: Array<{ href: string; label: string; icon: NavIcon }>;
}

const isActive = (pathname: string, href: string) =>
  pathname === href || pathname.startsWith(`${href}/`);

/**
 * Sidebar + top bar. The sidebar is one <nav> in every layout: a full-height column from `lg`, a
 * drawer below it (opened from the top bar; Escape, the backdrop or following a link closes it).
 * Which links it holds is decided on the server; this only lays them out and marks the current page.
 */
export function ShellFrame({
  brand,
  navLabel,
  groups,
  topBar,
  children,
}: {
  brand: ReactNode;
  navLabel: string;
  groups: ShellNavGroup[];
  topBar: ReactNode;
  children: ReactNode;
}) {
  const t = useT();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <div className="min-h-screen lg:flex">
      {open ? (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-30 bg-[#0e0e24]/40 backdrop-blur-[1px] lg:hidden"
          onClick={() => setOpen(false)}
        />
      ) : null}
      <aside
        id="app-sidebar"
        className={cn(
          'fixed inset-y-0 left-0 z-40 flex w-72 flex-col border-r bg-card transition-transform duration-200 lg:visible lg:static lg:z-auto lg:w-64 lg:shrink-0 lg:translate-x-0 lg:transition-none',
          open ? 'visible translate-x-0 shadow-xl' : 'invisible -translate-x-full',
        )}
      >
        <div className="flex h-16 shrink-0 items-center justify-between gap-2 border-b px-4">
          {brand}
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="inline-flex size-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden"
          >
            <X className="size-5" aria-hidden="true" />
            <span className="sr-only">{t('shell.closeMenu')}</span>
          </button>
        </div>
        <nav aria-label={navLabel} className="flex-1 overflow-y-auto px-3 py-4">
          {groups.map((group, index) => (
            <div key={group.label ?? index} className="mb-5 last:mb-0">
              {group.label ? (
                <p className="px-3 pb-1.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                  {group.label}
                </p>
              ) : null}
              <ul className="grid gap-0.5">
                {group.items.map((item) => {
                  const active = isActive(pathname, item.href);
                  const Icon = NAV_ICONS[item.icon];
                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        aria-current={active ? 'page' : undefined}
                        className={cn(
                          'relative flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                          active
                            ? 'bg-secondary text-secondary-foreground before:absolute before:inset-y-1.5 before:-left-3 before:w-1 before:rounded-r-full before:bg-primary'
                            : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                        )}
                      >
                        <Icon className="size-4 shrink-0" aria-hidden="true" />
                        {item.label}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>
      </aside>

      <div className="flex min-h-screen min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b bg-card/90 px-4 backdrop-blur supports-[backdrop-filter]:bg-card/80 lg:px-8">
          <button
            type="button"
            aria-controls="app-sidebar"
            aria-expanded={open}
            onClick={() => setOpen(true)}
            className="-ml-1 inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden"
          >
            <Menu className="size-5" aria-hidden="true" />
            <span className="sr-only">{t('shell.openMenu')}</span>
          </button>
          {topBar}
        </header>
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          {children}
        </main>
      </div>
    </div>
  );
}
