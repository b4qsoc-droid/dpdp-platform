'use client';

import { Button } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';

/** Turns an approved, non-default language on or off for the workspace. */
export function LanguageToggle({ locale, enabled }: { locale: string; enabled: boolean }) {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle() {
    setBusy(true);
    setError(null);
    const result = await send(
      enabled ? 'DELETE' : 'PUT',
      `/api/v1/tenant/languages/${encodeURIComponent(locale)}`,
    );
    setBusy(false);
    if (!result.ok) {
      setError(
        result.code === 'language_not_available'
          ? t('languages.notAvailableError')
          : result.code === 'default_language'
            ? t('languages.defaultError')
            : describeError(t, result, t('languages.changeFailed')),
      );
      return;
    }
    router.refresh();
  }

  return (
    <div className="grid justify-items-end gap-1">
      <Button size="sm" variant="outline" onClick={toggle} disabled={busy}>
        {enabled ? t('languages.disable') : t('languages.enable')}
      </Button>
      {error ? (
        <span role="alert" className="text-xs text-destructive">
          {error}
        </span>
      ) : null}
    </div>
  );
}
