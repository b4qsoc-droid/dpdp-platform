'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { applyThemeChoice, THEME_SCRIPT } from '@/lib/theme';

const noSubscription = () => () => {};

/**
 * THEME_SCRIPT in <head>, in the server-rendered HTML only, so the theme is set before the first
 * paint. React must never create the <script> in the browser: it would not run there, and React
 * reports it as an error ("Encountered a script tag while rendering React component"). That would
 * happen whenever the root layout is rendered on the client instead of hydrated, as for a 404 or an
 * error page. So the element exists only while the server HTML is hydrated (the server snapshot), and
 * a client render sets data-theme from the effect instead (React has then reset <html>'s attributes).
 */
export function ThemeScript({ nonce }: { nonce?: string }) {
  const hydrating = useSyncExternalStore(
    noSubscription,
    () => false,
    () => true,
  );
  useEffect(() => {
    applyThemeChoice();
  }, []);
  if (!hydrating) return null;
  return (
    <script nonce={nonce} suppressHydrationWarning>
      {THEME_SCRIPT}
    </script>
  );
}
