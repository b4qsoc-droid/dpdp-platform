'use client';

import type { Schemas } from '@dpdp/shared-types';
import { Badge } from '@dpdp/ui';
import { useT } from '@/i18n/client';
import {
  APPLICABILITY_LABEL_KEY,
  STATUS_LABEL_KEY,
  TASK_STATUS_LABEL_KEY,
} from '@/lib/compliance-labels';

const STATUS_VARIANT: Record<
  Schemas['ControlStatus'],
  'success' | 'warning' | 'destructive' | 'secondary' | 'outline'
> = {
  UNKNOWN: 'outline',
  GAP: 'destructive',
  PARTIAL: 'warning',
  IN_REVIEW: 'secondary',
  VERIFIED: 'success',
  FAILED: 'destructive',
  EXPIRED: 'warning',
};

export function StatusBadge({ status }: { status: Schemas['ControlStatus'] }) {
  const t = useT();
  return (
    <Badge variant={STATUS_VARIANT[status]} data-testid="control-status">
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
    <Badge variant={status === 'DONE' ? 'success' : status === 'BLOCKED' ? 'warning' : 'secondary'}>
      {t(TASK_STATUS_LABEL_KEY[status])}
    </Badge>
  );
}
