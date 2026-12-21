import 'server-only';
import type { Schemas } from '@dpdp/shared-types';
import { cache } from 'react';
import { api, type ApiResult } from './api';
export * from './governance-labels';

export type DataAsset = Schemas['DataAsset'];
export type Ropa = Schemas['Ropa'];
export type Recipient = Schemas['Recipient'];
export type Evidence = Schemas['Evidence'];
export type RetentionRule = Schemas['RetentionRule'];

interface Page<T> {
  data: T[];
  next_cursor: string | null;
}

/** Follows the cursor to fill a pick-list (at most `max` rows). Stops quietly on a refusal. */
export async function listAll<T>(path: string, max = 300): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | null = null;
  const sep = path.includes('?') ? '&' : '?';
  while (out.length < max) {
    const result: ApiResult<Page<T>> = await api<Page<T>>(
      'GET',
      `${path}${sep}limit=100${cursor ? `&cursor=${cursor}` : ''}`,
    );
    if (!result.data) break;
    out.push(...result.data.data);
    cursor = result.data.next_cursor;
    if (!cursor) break;
  }
  return out;
}

/** user id -> display name, for submitters and owners. Empty when the role may not list members. */
export const memberLabels = cache(async (): Promise<Map<string, string>> => {
  const members = await api<Schemas['MemberPage']>('GET', '/api/v1/tenant/members?limit=100');
  return new Map((members.data?.data ?? []).map((m) => [m.user.id, m.user.name || m.user.email]));
});

/** A cursor from the address bar: only a UUID is passed on. */
export const cursorParam = (value: string | undefined) =>
  value && /^[0-9a-f-]{36}$/i.test(value) ? value : null;
