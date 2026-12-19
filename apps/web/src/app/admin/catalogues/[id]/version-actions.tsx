'use client';

import type { Schemas } from '@dpdp/shared-types';
import { Alert, Button, Checkbox, Label } from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';

/**
 * Publish (with the GRC owner's approval confirmed), discard a draft, or retire an approved version.
 * Shown to SUPER_ADMIN only; the API refuses the same actions to every other role.
 */
export function VersionActions({
  versionId,
  status,
}: {
  versionId: string;
  status: Schemas['CatalogueStatus'];
}) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmGrc, setConfirmGrc] = useState(false);
  const [confirming, setConfirming] = useState<'discard' | 'retire' | null>(null);
  const base = `/api/v1/admin/catalogue/versions/${versionId}`;

  async function act(method: 'POST' | 'DELETE', path: string, payload?: unknown) {
    setBusy(true);
    setError(null);
    const result = await send(method, path, payload);
    setBusy(false);
    if (!result.ok) {
      setConfirming(null);
      setError(describeError(t, result, t('catalogues.actionFailed')));
      return false;
    }
    return true;
  }

  async function publish() {
    if (await act('POST', `${base}/publish`, { confirm_grc_approval: true })) router.refresh();
  }
  async function discard() {
    if (await act('DELETE', base)) {
      router.push('/admin/catalogues');
      router.refresh();
    }
  }
  async function retire() {
    if (await act('POST', `${base}/retire`)) {
      setConfirming(null);
      router.refresh();
    }
  }

  if (status === 'RETIRED') return null;

  return (
    <div className="grid gap-4" data-testid="catalogue-actions">
      {error ? (
        <Alert variant="destructive" data-testid="catalogue-action-error">
          {error}
        </Alert>
      ) : null}

      {status === 'DRAFT' ? (
        <>
          <div className="grid gap-3 rounded-md border p-3">
            <p className="text-sm">{t('catalogues.publishHint')}</p>
            <div className="flex items-start gap-2">
              <Checkbox
                id="confirm-grc-approval"
                checked={confirmGrc}
                onChange={(e) => setConfirmGrc(e.target.checked)}
                data-testid="confirm-grc-approval"
              />
              <Label htmlFor="confirm-grc-approval" className="font-normal">
                {t('catalogues.confirmGrc')}
              </Label>
            </div>
            <div>
              <Button
                disabled={busy || !confirmGrc}
                onClick={publish}
                data-testid="publish-catalogue"
              >
                {t('catalogues.publish')}
              </Button>
            </div>
          </div>

          {confirming === 'discard' ? (
            <div className="grid gap-2 rounded-md border border-destructive/50 p-3" role="group">
              <p className="text-sm">{t('catalogues.discardConfirm')}</p>
              <div className="flex gap-2">
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={busy}
                  onClick={discard}
                  data-testid="discard-confirm"
                >
                  {t('catalogues.discardYes')}
                </Button>
                <Button size="sm" variant="outline" onClick={() => setConfirming(null)}>
                  {t('catalogues.cancel')}
                </Button>
              </div>
            </div>
          ) : (
            <div>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => setConfirming('discard')}
                data-testid="discard-catalogue"
              >
                {t('catalogues.discard')}
              </Button>
            </div>
          )}
        </>
      ) : null}

      {status === 'APPROVED' ? (
        confirming === 'retire' ? (
          <div className="grid gap-2 rounded-md border border-warning/50 p-3" role="group">
            <p className="text-sm">{t('catalogues.retireConfirm')}</p>
            <div className="flex gap-2">
              <Button size="sm" disabled={busy} onClick={retire} data-testid="retire-confirm">
                {t('catalogues.retireYes')}
              </Button>
              <Button size="sm" variant="outline" onClick={() => setConfirming(null)}>
                {t('catalogues.cancel')}
              </Button>
            </div>
          </div>
        ) : (
          <div>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => setConfirming('retire')}
              data-testid="retire-catalogue"
            >
              {t('catalogues.retire')}
            </Button>
          </div>
        )
      ) : null}
    </div>
  );
}
