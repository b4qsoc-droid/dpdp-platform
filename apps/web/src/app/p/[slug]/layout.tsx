import { getT } from '@/i18n/server';
import { headers } from 'next/headers';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { getCentre } from './centre';

const HEX = /^#[0-9a-fA-F]{6}$/;

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const centre = await getCentre(slug);
  return { title: { default: centre.display_name, template: `%s | ${centre.display_name}` } };
}

/**
 * Public shell. Branding is two allow-listed colours, re-checked here before they reach a <style>
 * element (carrying the request's CSP nonce); nothing else from the tenant is ever rendered as markup.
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
  const vars = [
    primary && HEX.test(primary) ? `--primary:${primary};--ring:${primary};` : '',
    accent && HEX.test(accent) ? `--ring:${accent};` : '',
  ].join('');
  const css = vars ? `:root{${vars}}` : null;
  const base = `/p/${slug}`;
  return (
    <div className="min-h-screen">
      {css ? <style nonce={nonce}>{css}</style> : null}
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:rounded focus:bg-card focus:px-3 focus:py-2"
      >
        {t('portal.skipToContent')}
      </a>
      <header className="border-b bg-card">
        <div className="mx-auto flex max-w-3xl flex-col gap-2 px-4 py-3">
          <Link href={base} className="text-lg font-semibold" data-testid="centre-name">
            {centre.display_name}
          </Link>
          <nav aria-label={t('portal.navLabel')} className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <Link className="text-primary underline" href={base}>
              {t('portal.navNotices')}
            </Link>
            <Link className="text-primary underline" href={`${base}/verify?purpose=manage_consent`}>
              {t('portal.navConsent')}
            </Link>
            <Link
              className="text-primary underline"
              href={`${base}/verify?purpose=privacy_request`}
            >
              {t('portal.navRequest')}
            </Link>
            <Link className="text-primary underline" href={`${base}/verify?purpose=grievance`}>
              {t('portal.navGrievance')}
            </Link>
          </nav>
        </div>
      </header>
      <main id="main" className="mx-auto max-w-3xl px-4 py-6">
        {children}
      </main>
    </div>
  );
}
