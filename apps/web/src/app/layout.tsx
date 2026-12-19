import type { Metadata } from 'next';
import { connection } from 'next/server';
import type { ReactNode } from 'react';
import { I18nProvider } from '@/i18n/client';
import { messagesFor } from '@/i18n/config';
import { getLocale, getT } from '@/i18n/server';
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
  return (
    <html lang={locale}>
      <body className="min-h-screen">
        <I18nProvider locale={locale} messages={messagesFor(locale)}>
          {children}
        </I18nProvider>
      </body>
    </html>
  );
}
