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
import { formatDate, ROLE_LABELS } from '@/lib/format';
import { roleMay } from '@/lib/role-hints';
import { requireWorkspace } from '@/lib/session';
import { InviteForm } from './invite-form';
import { RevokeInvitationButton } from './revoke-invitation-button';

export const metadata: Metadata = { title: 'Team' };

export default async function TeamPage() {
  const { membership } = await requireWorkspace();
  const members = await api<Schemas['MemberPage']>('GET', '/api/v1/tenant/members?limit=100');
  if (!members.data) {
    return (
      <div className="grid gap-4">
        <h1 className="text-2xl font-semibold">Team</h1>
        <AccessDenied what="the team list" />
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
        <h1 className="text-2xl font-semibold">Team</h1>
        <p className="text-sm text-muted-foreground">People who can sign in to this workspace.</p>
      </div>

      {mayManage ? (
        <Card>
          <CardHeader>
            <CardTitle>Invite someone</CardTitle>
            <CardDescription>
              They receive a single-use link by email, valid for 7 days. Scoped access (for example
              limiting a department owner to one department) is not available yet.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <InviteForm />
          </CardContent>
        </Card>
      ) : (
        <p className="text-sm text-muted-foreground" data-testid="no-invite-note">
          Only a client admin can invite people or revoke invitations.
        </p>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Members ({active.length})</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Email</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Since</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody data-testid="member-rows">
              {active.map((m) => (
                <TableRow key={m.membership_id}>
                  <TableCell>{m.user.name}</TableCell>
                  <TableCell>{m.user.email}</TableCell>
                  <TableCell>
                    <Badge variant="secondary">{ROLE_LABELS[m.role] ?? m.role}</Badge>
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
          <CardTitle>Pending invitations ({pending.length})</CardTitle>
        </CardHeader>
        <CardContent>
          {invitations.data === null ? (
            <AccessDenied what="the invitation list" />
          ) : pending.length === 0 ? (
            <EmptyState title="No pending invitations" />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Email</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Expires</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody data-testid="invitation-rows">
                {pending.map((i) => (
                  <TableRow key={i.id}>
                    <TableCell>{i.email}</TableCell>
                    <TableCell>{ROLE_LABELS[i.role] ?? i.role}</TableCell>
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
