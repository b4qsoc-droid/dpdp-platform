'use client';

import { Alert, Button } from '@dpdp/ui';

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <Alert variant="destructive" data-testid="screen-error" className="grid gap-2">
      <p>This screen could not be shown. Nothing was changed.</p>
      <div>
        <Button size="sm" variant="outline" onClick={reset}>
          Try again
        </Button>
      </div>
    </Alert>
  );
}
