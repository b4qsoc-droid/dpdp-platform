'use client';

import { Alert, Button } from '@dpdp/ui';
import { useT } from '@/i18n/client';

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  const t = useT();
  return (
    <Alert variant="destructive" data-testid="screen-error" className="grid gap-2">
      <p>{t('consent.shared.thisScreenCouldNotBe')}</p>
      <div>
        <Button size="sm" variant="outline" onClick={reset}>
          {t('consent.shared.tryAgain')}
        </Button>
      </div>
    </Alert>
  );
}
