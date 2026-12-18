import type { Schemas } from '@dpdp/shared-types';
import { Badge } from '@dpdp/ui';

const VARIANT: Record<
  Schemas['TenantStatus'],
  'success' | 'warning' | 'destructive' | 'secondary'
> = {
  PENDING_VERIFICATION: 'secondary',
  PROVISIONED: 'secondary',
  CONFIGURING: 'secondary',
  ACTIVE: 'success',
  SUSPENDED: 'destructive',
  OFFBOARDING: 'warning',
  CLOSED: 'secondary',
};

export function TenantStatusBadge({ status }: { status: Schemas['TenantStatus'] }) {
  return <Badge variant={VARIANT[status]}>{status}</Badge>;
}
