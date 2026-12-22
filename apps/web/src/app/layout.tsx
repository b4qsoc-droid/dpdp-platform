import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { connection } from 'next/server';
import type { ReactNode } from 'react';
import { I18nProvider } from '@/i18n/client';
import { messagesFor } from '@/i18n/config';
import { getLocale, getT } from '@/i18n/server';
import { THEME_SCRIPT } from '@/lib/theme';
import './globals.css';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  const name = t('app.name');
  return {
    title: { default: name, template: t('meta.titleTemplate', { name }) },
    description: t('app.description'),
    referrer: 'no-referrer',
  };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Opt every page into dynamic rendering: the CSP nonce (proxy.ts) is new for each request.
  await connection();
  const locale = await getLocale();
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return (
    // data-theme is set by THEME_SCRIPT before React hydrates, hence suppressHydrationWarning.
    <html lang={locale} suppressHydrationWarning>
      <head>
        <script nonce={nonce} suppressHydrationWarning>
          {THEME_SCRIPT}
        </script>
      </head>
      <body className="min-h-screen">
        <I18nProvider locale={locale} messages={messagesFor(locale)}>
          {children}
        </I18nProvider>
      </body>
    </html>
  );
}
