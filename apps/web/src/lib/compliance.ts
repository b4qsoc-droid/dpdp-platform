import 'server-only';
import type { Schemas } from '@dpdp/shared-types';
import { cache } from 'react';
import { api } from './api';
export * from './compliance-labels';

export type Assessment = Schemas['Assessment'];
export type CatalogueSummary = Schemas['CatalogueVersionSummary'];
export type ControlStatus = Schemas['ControlStatus'];
export type ControlApplicability = Schemas['ControlApplicability'];

export type ComplianceState =
  | { state: 'no_catalogue' }
  // The catalogue read failed: `entitlement_required` (not in the plan), or any other answer, which the
  // layout turns into the page's status with failPage (403, 404, or HTTP 500 for a 5xx).
  | { state: 'unavailable'; status: number; code: string | null }
  | { state: 'ready'; catalogues: CatalogueSummary[]; current: Assessment | null };

/**
 * One read per request (React cache) that every compliance page and the layout share. "No
 * catalogue" means exactly that: no approved catalogue version exists AND the workspace has no
 * assessment (an assessment keeps working after its catalogue is retired). Nothing is invented.
 */
export const loadCompliance = cache(async (): Promise<ComplianceState> => {
  const [catalogues, assessments] = await Promise.all([
    api<Schemas['CatalogueVersionList']>('GET', '/api/v1/compliance/catalogue'),
    api<Schemas['AssessmentPage']>('GET', '/api/v1/assessments?limit=1'),
  ]);
  if (!catalogues.data) {
    return {
      state: 'unavailable',
      status: catalogues.status,
      code: catalogues.error?.code ?? null,
    };
  }
  const current = assessments.data?.data[0] ?? null;
  if (catalogues.data.data.length === 0 && !current) return { state: 'no_catalogue' };
  return { state: 'ready', catalogues: catalogues.data.data, current };
});

/** user id -> "Name" for owners and assignees. Empty when the role may not list members. */
export const memberNames = cache(async (): Promise<Map<string, string>> => {
  const members = await api<Schemas['MemberPage']>('GET', '/api/v1/tenant/members?limit=100');
  return new Map((members.data?.data ?? []).map((m) => [m.user.id, m.user.name || m.user.email]));
});
