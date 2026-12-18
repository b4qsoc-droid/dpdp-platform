import 'server-only';
import { MFA_REQUIRED_ROLES } from '@dpdp/auth';
import type { Schemas } from '@dpdp/shared-types';
import { notFound, redirect } from 'next/navigation';
import { cache } from 'react';
import { api } from './api';

export type Me = Schemas['MeResponse'];
export type Membership = Me['memberships'][number];

/** The signed-in user (one /me call per request), or null. */
export const getMe = cache(async (): Promise<Me | null> => {
  const result = await api<Me>('GET', '/api/v1/me');
  return result.data;
});

/** Redirects to sign-in when there is no session. */
export async function requireMe(): Promise<Me> {
  const me = await getMe();
  if (!me) redirect('/sign-in');
  if (!me.session.email_verified) redirect('/verify-email');
  return me;
}

const needsMfa = (role: Membership['role']) => MFA_REQUIRED_ROLES.has(role);

/**
 * Where a signed-in user belongs next. The order mirrors the onboarding the API enforces:
 * second factor (the creator of a workspace becomes its CLIENT_ADMIN), then the agreements, then the
 * workspace. A member goes to the workspace picked for this session.
 */
export async function homePath(me: Me): Promise<string> {
  if (me.platform_role && me.memberships.length === 0) {
    if (!me.session.two_factor_enabled) return '/mfa/setup';
    if (!me.session.mfa_verified) return '/mfa/verify';
    return '/admin';
  }
  if (me.memberships.length === 0) {
    if (!me.session.two_factor_enabled) return '/mfa/setup';
    const terms = await api<Schemas['CurrentTermsResponse']>('GET', '/api/v1/terms/current');
    const open = (terms.data?.data ?? []).filter(
      (t) => t.acceptance_scope === 'USER' && !t.accepted,
    );
    return open.length > 0 ? '/terms' : '/workspace/new';
  }
  const active = me.memberships.find((m) => m.tenant_id === me.session.active_tenant_id);
  if (!active) return me.memberships.length === 1 ? '/workspace' : '/workspaces';
  if (needsMfa(active.role) && !me.session.two_factor_enabled) return '/mfa/setup';
  if (needsMfa(active.role) && !me.session.mfa_verified) return '/mfa/verify';
  return '/workspace';
}

export interface Workspace {
  me: Me;
  membership: Membership;
}

/**
 * For every page inside a workspace: a verified session, a selected workspace (selected for the
 * visitor when they have exactly one) and the second factor their role needs. The API checks all of
 * it again on every call; this only decides where to send the visitor.
 */
export async function requireWorkspace(): Promise<Workspace> {
  let me = await requireMe();
  if (me.memberships.length === 0) redirect(await homePath(me));
  let active = me.memberships.find((m) => m.tenant_id === me.session.active_tenant_id);
  if (!active) {
    if (me.memberships.length !== 1) redirect('/workspaces');
    const only = me.memberships[0]!;
    const selected = await api('PUT', '/api/v1/session/tenant', { tenant_id: only.tenant_id });
    if (!selected.ok) redirect('/workspaces');
    active = only;
    me = { ...me, session: { ...me.session, active_tenant_id: only.tenant_id } };
  }
  if (needsMfa(active.role) && !me.session.two_factor_enabled) redirect('/mfa/setup');
  if (needsMfa(active.role) && !me.session.mfa_verified) redirect('/mfa/verify');
  return { me, membership: active };
}

/** For the Super Admin pages: active platform staff with a verified second factor, else 404. */
export async function requireStaff(): Promise<
  Me & { platform_role: NonNullable<Me['platform_role']> }
> {
  const me = await requireMe();
  if (!me.platform_role) notFound(); // no hint that a console exists
  if (!me.session.two_factor_enabled) redirect('/mfa/setup');
  if (!me.session.mfa_verified) redirect('/mfa/verify');
  return me as Me & { platform_role: NonNullable<Me['platform_role']> };
}
