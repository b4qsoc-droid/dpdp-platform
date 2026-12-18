import type { Schemas } from '@dpdp/shared-types';
import { Badge } from '@dpdp/ui';
import { APPLICABILITY_LABEL, STATUS_LABEL, TASK_STATUS_LABEL } from '@/lib/compliance-labels';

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
  return (
    <Badge variant={STATUS_VARIANT[status]} data-testid="control-status">
      {STATUS_LABEL[status]}
    </Badge>
  );
}

export function ApplicabilityBadge({ value }: { value: Schemas['ControlApplicability'] }) {
  return (
    <Badge variant={value === 'APPLICABLE' ? 'secondary' : 'outline'}>
      {APPLICABILITY_LABEL[value]}
    </Badge>
  );
}

export function TaskStatusBadge({ status }: { status: Schemas['TaskStatus'] }) {
  return (
    <Badge variant={status === 'DONE' ? 'success' : status === 'BLOCKED' ? 'warning' : 'secondary'}>
      {TASK_STATUS_LABEL[status]}
    </Badge>
  );
}
