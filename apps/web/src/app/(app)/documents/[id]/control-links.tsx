'use client';

import type { Schemas } from '@dpdp/shared-types';
import { Alert, Button, EmptyState } from '@dpdp/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { StatusBadge } from '@/components/compliance/badges';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';

type Ref = Schemas['DocumentControlRef'];

/**
 * Links between this document and assessment controls. A link records a relationship only: the
 * control's status is unchanged and nothing here claims the control is met. Verifying a control
 * stays a separate, reviewed step on the control's own page.
 */
export function ControlLinks({
  documentId,
  linked,
  suggested,
  mayEdit,
}: {
  documentId: string;
  linked: Ref[];
  suggested: Ref[];
  mayEdit: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(ids: string[]) {
    setBusy(true);
    setError(null);
    const result = await send('PUT', `/api/v1/documents/${documentId}/controls`, {
      control_ids: ids,
    });
    setBusy(false);
    if (!result.ok) {
      setError(
        result.code === 'invalid_control'
          ? t('documents.invalidControl')
          : describeError(t, result, t('documents.linkFailed')),
      );
      return;
    }
    router.refresh();
  }
  const ids = linked.map((c) => c.control_id);

  return (
    <div className="grid gap-4" data-testid="control-links">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <p className="text-sm text-muted-foreground" data-testid="no-verification-note">
        {t('documents.linkNote')}
      </p>
      {linked.length === 0 ? (
        <EmptyState title={t('documents.noLinks')}>
          <span>{t('documents.noLinksHint')}</span>
        </EmptyState>
      ) : (
        <ul className="grid gap-2" data-testid="linked-controls">
          {linked.map((c) => (
            <li key={c.control_id} className="flex flex-wrap items-center gap-2 text-sm">
              <Link href={`/compliance/controls/${c.control_id}`} className="font-medium underline">
                {c.code}
              </Link>
              <span>{c.title}</span>
              <StatusBadge status={c.status} />
              {mayEdit ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => save(ids.filter((x) => x !== c.control_id))}
                >
                  {t('documents.unlink')}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {mayEdit && suggested.length > 0 ? (
        <div className="grid gap-2">
          <h3 className="text-sm font-medium">{t('documents.suggested')}</h3>
          <p className="text-xs text-muted-foreground">{t('documents.suggestedHint')}</p>
          <ul className="grid gap-2" data-testid="suggested-controls">
            {suggested.map((c) => (
              <li key={c.control_id} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium">{c.code}</span>
                <span>{c.title}</span>
                <StatusBadge status={c.status} />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => save([...ids, c.control_id])}
                  data-testid={`link-${c.code}`}
                >
                  {t('documents.link')}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
