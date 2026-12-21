import type { TenantContext, TenantDb } from '@dpdp/database';
import { TEMPLATES, type TemplateKey } from './templates.js';

export type Channel = 'IN_APP' | 'EMAIL';

export interface NotifySpec {
  userId: string;
  template: TemplateKey;
  channels: readonly Channel[];
  /** Identifies the thing being notified about, e.g. `evt:<event id>:<template>`. */
  dedupe: string;
  relatedType?: string;
  relatedId?: string;
}

export interface NotifyResult {
  /** Rows inserted by this call (0 when everything already existed). */
  created: number;
  /** EMAIL notifications of these specs that still have to be sent (QUEUED), new or from an earlier run. */
  pendingEmailIds: string[];
}

/**
 * Creates notification rows idempotently. The unique (tenant_id, dedupe_key) index makes a repeat of
 * the same event or the same day's reminder a no-op, whoever runs it and however often. Rows hold
 * ids, a template key and a path: never an address (that is resolved when the email is sent).
 */
export async function createNotifications(
  db: TenantDb,
  ctx: TenantContext,
  specs: readonly NotifySpec[],
  now: Date = new Date(),
): Promise<NotifyResult> {
  const data = specs.flatMap((spec) =>
    spec.channels.map((channel) => ({
      tenantId: ctx.tenantId,
      channel,
      recipientUserId: spec.userId,
      templateKey: spec.template,
      subjectLine: TEMPLATES[spec.template].title,
      payload: { link: TEMPLATES[spec.template].path },
      // An in-app notification is delivered the moment it exists.
      status: channel === 'IN_APP' ? ('SENT' as const) : ('QUEUED' as const),
      sentAt: channel === 'IN_APP' ? now : null,
      dedupeKey: `${spec.dedupe}:${spec.userId}:${channel}`,
      relatedType: spec.relatedType ?? null,
      relatedId: spec.relatedId ?? null,
    })),
  );
  if (data.length === 0) return { created: 0, pendingEmailIds: [] };
  const inserted = await db.notification.createMany({ data, skipDuplicates: true });
  const pending = await db.notification.findMany({
    where: {
      tenantId: ctx.tenantId,
      channel: 'EMAIL',
      status: 'QUEUED',
      dedupeKey: { in: data.filter((d) => d.channel === 'EMAIL').map((d) => d.dedupeKey) },
    },
    select: { id: true },
  });
  return { created: inserted.count, pendingEmailIds: pending.map((p) => p.id) };
}

/** Active CLIENT_ADMINs of the current tenant. */
export async function clientAdminIds(db: TenantDb, ctx: TenantContext): Promise<string[]> {
  const rows = await db.membership.findMany({
    where: { tenantId: ctx.tenantId, role: 'CLIENT_ADMIN', status: 'ACTIVE' },
    select: { userId: true },
    orderBy: { id: 'asc' },
  });
  return rows.map((r) => r.userId);
}

/**
 * Active CLIENT_ADMINs and PRIVACY_OFFICERs of the current tenant: the people who act on governance
 * reminders (incidents, retention, vendors, findings). Ids only.
 */
export async function governanceRecipientIds(db: TenantDb, ctx: TenantContext): Promise<string[]> {
  const rows = await db.membership.findMany({
    where: {
      tenantId: ctx.tenantId,
      role: { in: ['CLIENT_ADMIN', 'PRIVACY_OFFICER'] },
      status: 'ACTIVE',
    },
    select: { userId: true },
    orderBy: { id: 'asc' },
  });
  return [...new Set(rows.map((r) => r.userId))];
}
