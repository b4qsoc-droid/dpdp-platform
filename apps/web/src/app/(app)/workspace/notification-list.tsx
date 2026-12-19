'use client';

import type { Schemas } from '@dpdp/shared-types';
import { Alert, Badge, Button } from '@dpdp/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';
import { formatDateTime } from '@/lib/format';

export function NotificationList({ items }: { items: Schemas['Notification'][] }) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function markRead(id: string) {
    setBusy(id);
    setError(null);
    const result = await send('POST', `/api/v1/tenant/notifications/${id}/read`, {});
    setBusy(null);
    if (!result.ok) {
      setError(describeError(t, result, t('notifications.markFailed')));
      return;
    }
    router.refresh();
  }

  return (
    <div className="grid gap-2">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <ul className="divide-y rounded-md border" data-testid="notifications">
        {items.map((n) => (
          <li key={n.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
            <div className="grid gap-0.5">
              <span className={n.read_at ? 'text-muted-foreground' : 'font-medium'}>
                {n.link ? (
                  <Link className="underline-offset-2 hover:underline" href={n.link}>
                    {n.title}
                  </Link>
                ) : (
                  n.title
                )}
              </span>
              <span className="text-xs text-muted-foreground">{formatDateTime(n.created_at)}</span>
            </div>
            {n.read_at ? (
              <Badge variant="outline">{t('notifications.read')}</Badge>
            ) : (
              <Button
                size="sm"
                variant="outline"
                disabled={busy === n.id}
                onClick={() => markRead(n.id)}
              >
                {t('notifications.markRead')}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
