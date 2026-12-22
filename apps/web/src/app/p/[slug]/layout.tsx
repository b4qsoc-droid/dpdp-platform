import { getT } from '@/i18n/server';
import { headers } from 'next/headers';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { ThemeToggle } from '@/components/theme-toggle';
import { portalThemeCss } from '@/lib/portal-theme';
import { getCentre } from './centre';

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const centre = await getCentre(slug);
  return { title: { default: centre.display_name, template: `%s | ${centre.display_name}` } };
}

/**
 * Public shell. Branding is two allow-listed colours, re-checked here before they reach a <style>
 * element (carrying the request's CSP nonce); nothing else from the tenant is ever rendered as markup.
 * The colours are adjusted to stay readable in light and dark mode (lib/portal-theme). The product's
 * own brand appears only in the small "Powered by" line.
 */
export default async function PortalLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const t = await getT();
  const { slug } = await params;
  const centre = await getCentre(slug);
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  const { primary_color: primary, accent_color: accent } = centre.branding;
  const css = portalThemeCss(primary, accent);
  const base = `/p/${slug}`;
  const navLink =
    'rounded-md px-1 py-0.5 font-medium text-primary underline underline-offset-4 hover:decoration-2';
  return (
    <div className="flex min-h-screen flex-col">
      <style nonce={nonce}>{css}</style>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:rounded focus:bg-card focus:px-3 focus:py-2"
      >
        {t('portal.skipToContent')}
      </a>
      <header className="border-b bg-card">
        <div className="h-1 bg-primary" aria-hidden="true" />
        <div className="mx-auto flex max-w-3xl flex-col gap-3 px-4 py-4 sm:px-6">
          <div className="flex items-start justify-between gap-3">
            <Link
              href={base}
              className="font-heading text-xl font-bold text-foreground"
              data-testid="centre-name"
            >
              {centre.display_name}
            </Link>
            <ThemeToggle className="shrink-0" />
          </div>
          <nav aria-label={t('portal.navLabel')} className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <Link className={navLink} href={base}>
              {t('portal.navNotices')}
            </Link>
            <Link className={navLink} href={`${base}/verify?purpose=manage_consent`}>
              {t('portal.navConsent')}
            </Link>
            <Link className={navLink} href={`${base}/verify?purpose=privacy_request`}>
              {t('portal.navRequest')}
            </Link>
            <Link className={navLink} href={`${base}/verify?purpose=grievance`}>
              {t('portal.navGrievance')}
            </Link>
          </nav>
        </div>
      </header>
      <main id="main" className="mx-auto w-full max-w-3xl flex-1 px-4 py-8 sm:px-6">
        {children}
      </main>
      <footer className="mx-auto w-full max-w-3xl px-4 pb-6 sm:px-6">
        <p className="border-t pt-4 text-xs text-muted-foreground" data-testid="powered-by">
          {t('portal.poweredBy', { name: t('app.name') })}
        </p>
      </footer>
    </div>
  );
}
