import type { Schemas } from '@dpdp/shared-types';
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@dpdp/ui';
import type { Metadata } from 'next';
import { AccessDenied } from '@/components/access-denied';
import { api } from '@/lib/api';
import { formatDate, roleLabel } from '@/lib/format';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { InviteForm } from './invite-form';
import { RevokeInvitationButton } from './revoke-invitation-button';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('meta.team') };
}

export default async function TeamPage() {
  const { membership } = await requireWorkspace();
  const members = await api<Schemas['MemberPage']>('GET', '/api/v1/tenant/members?limit=100');
  const t = await getT();
  if (!members.data) {
    return (
      <div className="grid gap-4">
        <h1 className="text-2xl font-semibold">{t('nav.team')}</h1>
        <AccessDenied what={t('team.theList')} />
      </div>
    );
  }
  // Show the invite controls only to roles the API lets use them (cosmetic: the API decides).
  const mayManage = roleMay(membership.role, 'manage', 'tenant_admin');
  const invitations = await api<Schemas['InvitationPage']>(
    'GET',
    '/api/v1/tenant/invitations?limit=100',
  );
  const pending = (invitations.data?.data ?? []).filter((i) => i.status === 'PENDING');
  const active = members.data.data.filter((m) => m.status === 'ACTIVE');

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('nav.team')}</h1>
        <p className="text-sm text-muted-foreground">{t('team.intro')}</p>
      </div>

      {mayManage ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('team.inviteTitle')}</CardTitle>
            <CardDescription>{t('team.inviteHint')}</CardDescription>
          </CardHeader>
          <CardContent>
            <InviteForm />
          </CardContent>
        </Card>
      ) : (
        <p className="text-sm text-muted-foreground" data-testid="no-invite-note">
          {t('team.onlyAdmin')}
        </p>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{t('team.members', { count: active.length })}</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('team.col.name')}</TableHead>
                <TableHead>{t('team.col.email')}</TableHead>
                <TableHead>{t('team.col.role')}</TableHead>
                <TableHead>{t('team.col.since')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody data-testid="member-rows">
              {active.map((m) => (
                <TableRow key={m.membership_id}>
                  <TableCell>{m.user.name}</TableCell>
                  <TableCell>{m.user.email}</TableCell>
                  <TableCell>
                    <Badge variant="secondary">{roleLabel(t, m.role)}</Badge>
                  </TableCell>
                  <TableCell>{formatDate(m.created_at)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('team.pending', { count: pending.length })}</CardTitle>
        </CardHeader>
        <CardContent>
          {invitations.data === null ? (
            <AccessDenied what={t('team.theInvitations')} />
          ) : pending.length === 0 ? (
            <EmptyState title={t('team.noPending')} />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('team.col.email')}</TableHead>
                  <TableHead>{t('team.col.role')}</TableHead>
                  <TableHead>{t('team.col.expires')}</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody data-testid="invitation-rows">
                {pending.map((i) => (
                  <TableRow key={i.id}>
                    <TableCell>{i.email}</TableCell>
                    <TableCell>{roleLabel(t, i.role)}</TableCell>
                    <TableCell>{formatDate(i.expires_at)}</TableCell>
                    <TableCell className="text-right">
                      {mayManage ? <RevokeInvitationButton id={i.id} email={i.email} /> : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
