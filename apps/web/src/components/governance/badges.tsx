'use client';

import type { Schemas } from '@dpdp/shared-types';
import { Badge } from '@dpdp/ui';
import { useT } from '@/i18n/client';
import {
  EVIDENCE_STATUS_LABEL_KEY,
  ROPA_STATUS_LABEL_KEY,
  SCAN_LABEL_KEY,
  labelOf,
} from '@/lib/governance-labels';

export function EvidenceStatusBadge({ status }: { status: Schemas['EvidenceStatus'] }) {
  const t = useT();
  const variant =
    status === 'ACCEPTED'
      ? 'success'
      : status === 'REJECTED'
        ? 'destructive'
        : status === 'EXPIRED'
          ? 'attention'
          : 'secondary';
  return (
    <Badge variant={variant} dot>
      {labelOf(t, EVIDENCE_STATUS_LABEL_KEY, status)}
    </Badge>
  );
}

/** PENDING is shown as a warning on purpose: nothing can happen to the file until it is scanned. */
export function ScanBadge({ status }: { status: string }) {
  const t = useT();
  const variant = status === 'CLEAN' ? 'success' : status === 'PENDING' ? 'warning' : 'destructive';
  return (
    <Badge variant={variant} dot data-testid="scan-status">
      {labelOf(t, SCAN_LABEL_KEY, status)}
    </Badge>
  );
}

export function RopaStatusBadge({ status }: { status: Schemas['RopaStatus'] }) {
  const t = useT();
  return (
    <Badge variant={status === 'APPROVED' ? 'success' : 'secondary'} dot>
      {labelOf(t, ROPA_STATUS_LABEL_KEY, status)}
    </Badge>
  );
}
