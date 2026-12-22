'use client';

import type { Schemas } from '@dpdp/shared-types';
import { Badge, type BadgeVariant } from '@dpdp/ui';
import { useT } from '@/i18n/client';
import {
  APPLICABILITY_LABEL_KEY,
  STATUS_LABEL_KEY,
  TASK_STATUS_LABEL_KEY,
} from '@/lib/compliance-labels';

const STATUS_VARIANT: Record<Schemas['ControlStatus'], BadgeVariant> = {
  UNKNOWN: 'planned',
  GAP: 'destructive',
  PARTIAL: 'warning',
  IN_REVIEW: 'info',
  VERIFIED: 'success',
  FAILED: 'destructive',
  EXPIRED: 'attention',
};

export function StatusBadge({ status }: { status: Schemas['ControlStatus'] }) {
  const t = useT();
  return (
    <Badge variant={STATUS_VARIANT[status]} dot data-testid="control-status">
      {t(STATUS_LABEL_KEY[status])}
    </Badge>
  );
}

export function ApplicabilityBadge({ value }: { value: Schemas['ControlApplicability'] }) {
  const t = useT();
  return (
    <Badge variant={value === 'APPLICABLE' ? 'secondary' : 'outline'}>
      {t(APPLICABILITY_LABEL_KEY[value])}
    </Badge>
  );
}

export function TaskStatusBadge({ status }: { status: Schemas['TaskStatus'] }) {
  const t = useT();
  return (
    <Badge
      dot
      variant={status === 'DONE' ? 'success' : status === 'BLOCKED' ? 'warning' : 'secondary'}
    >
      {t(TASK_STATUS_LABEL_KEY[status])}
    </Badge>
  );
}
