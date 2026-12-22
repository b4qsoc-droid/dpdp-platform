import 'server-only';
import type { Schemas } from '@dpdp/shared-types';
import { api } from './api';

/** Active workspace members as select options (empty when the role may not list members). */
export async function memberOptions(): Promise<{ value: string; label: string }[]> {
  const res = await api<Schemas['MemberPage']>('GET', '/api/v1/tenant/members?limit=100');
  return (res.data?.data ?? [])
    .filter((m) => m.status === 'ACTIVE')
    .map((m) => ({ value: m.user.id, label: `${m.user.name} (${m.user.email})` }));
}
