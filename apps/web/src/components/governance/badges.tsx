import type { Schemas } from '@dpdp/shared-types';
import { Badge } from '@dpdp/ui';
import { EVIDENCE_STATUS_LABEL, ROPA_STATUS_LABEL, SCAN_LABEL } from '@/lib/governance-labels';

export function EvidenceStatusBadge({ status }: { status: Schemas['EvidenceStatus'] }) {
  const variant =
    status === 'ACCEPTED'
      ? 'success'
      : status === 'REJECTED' || status === 'EXPIRED'
        ? 'destructive'
        : 'secondary';
  return <Badge variant={variant}>{EVIDENCE_STATUS_LABEL[status]}</Badge>;
}

/** PENDING is shown as a warning on purpose: nothing can happen to the file until it is scanned. */
export function ScanBadge({ status }: { status: string }) {
  const variant = status === 'CLEAN' ? 'success' : status === 'PENDING' ? 'warning' : 'destructive';
  return (
    <Badge variant={variant} data-testid="scan-status">
      {SCAN_LABEL[status] ?? status}
    </Badge>
  );
}

export function RopaStatusBadge({ status }: { status: Schemas['RopaStatus'] }) {
  return (
    <Badge variant={status === 'APPROVED' ? 'success' : 'secondary'}>
      {ROPA_STATUS_LABEL[status]}
    </Badge>
  );
}
