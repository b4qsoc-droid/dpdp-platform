import type { Metadata } from 'next';
import { connection } from 'next/server';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'DPDP Platform', template: '%s | DPDP Platform' },
  description: 'Privacy management for the Digital Personal Data Protection Act, 2023.',
  referrer: 'no-referrer',
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Opt every page into dynamic rendering: the CSP nonce (proxy.ts) is new for each request.
  await connection();
  return (
    <html lang="en">
      <body className="min-h-screen">{children}</body>
    </html>
  );
}
