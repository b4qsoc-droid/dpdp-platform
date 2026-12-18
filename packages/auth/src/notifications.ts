/**
 * M33 notification inbox: the signed-in member's own notifications. Rows are created by the worker
 * (apps/worker) from outbox events and reminders; nothing here creates one.
 */
import { isUuid, withTenant } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import type { TenantRequestContext } from './context.js';
import { HttpError, notFound } from './errors.js';
import { toPage, type PageRequest } from './http.js';

const CHANNELS = ['EMAIL', 'IN_APP'] as const;

export interface NotificationQuery {
  channel: Schemas['NotificationChannel'];
  unreadOnly: boolean;
}

export function parseNotificationQuery(query: URLSearchParams): NotificationQuery {
  const channel = query.get('channel') ?? 'IN_APP';
  if (!(CHANNELS as readonly string[]).includes(channel)) {
    throw new HttpError(400, 'invalid_query', 'channel must be IN_APP or EMAIL');
  }
  const unread = query.get('unread');
  if (unread !== null && unread !== 'true' && unread !== 'false') {
    throw new HttpError(400, 'invalid_query', 'unread must be true or false');
  }
  return { channel: channel as Schemas['NotificationChannel'], unreadOnly: unread === 'true' };
}

const SELECT = {
  id: true,
  channel: true,
  templateKey: true,
  subjectLine: true,
  status: true,
  attempts: true,
  lastError: true,
  createdAt: true,
  sentAt: true,
  readAt: true,
  payload: true,
} as const;

type Row = {
  id: string;
  channel: Schemas['NotificationChannel'];
  templateKey: string;
  subjectLine: string;
  status: Schemas['NotificationStatus'];
  attempts: number;
  lastError: string | null;
  createdAt: Date;
  sentAt: Date | null;
  readAt: Date | null;
  payload: unknown;
};

/** Only a path inside this application is ever returned as a link. */
function linkOf(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const link = (payload as Record<string, unknown>).link;
  return typeof link === 'string' && /^\/[A-Za-z0-9/_-]*$/.test(link) ? link : null;
}

function toApi(row: Row): Schemas['Notification'] {
  return {
    id: row.id,
    channel: row.channel,
    template_key: row.templateKey,
    title: row.subjectLine,
    status: row.status,
    attempts: row.attempts,
    last_error: row.lastError,
    created_at: row.createdAt.toISOString(),
    sent_at: row.sentAt ? row.sentAt.toISOString() : null,
    read_at: row.readAt ? row.readAt.toISOString() : null,
    link: linkOf(row.payload),
  };
}

export async function listNotifications(
  ctx: TenantRequestContext,
  page: PageRequest,
  query: NotificationQuery,
): Promise<Schemas['NotificationPage']> {
  if (!ctx.userId) throw notFound();
  const userId = ctx.userId;
  const rows = await withTenant(ctx.db, (db) =>
    db.notification.findMany({
      where: {
        tenantId: ctx.tenantId,
        recipientUserId: userId,
        channel: query.channel,
        ...(query.unreadOnly ? { readAt: null } : {}),
        ...(page.cursor ? { id: { lt: page.cursor } } : {}),
      },
      select: SELECT,
      orderBy: { id: 'desc' }, // UUIDv7: newest first
      take: page.limit + 1,
    }),
  );
  const { data, next_cursor } = toPage(rows, page.limit, (r) => r.id);
  return { data: data.map(toApi), next_cursor };
}

export async function markNotificationRead(
  ctx: TenantRequestContext,
  id: string | undefined,
): Promise<Schemas['Notification']> {
  if (!id || !isUuid(id) || !ctx.userId) throw notFound();
  const userId = ctx.userId;
  return withTenant(ctx.db, async (db) => {
    // RLS limits this to the workspace; the explicit filters limit it to the caller's own row.
    const where = { id, tenantId: ctx.tenantId, recipientUserId: userId };
    const row = await db.notification.findFirst({ where, select: SELECT });
    if (!row) throw notFound();
    if (row.readAt) return toApi(row);
    await db.notification.updateMany({
      where: { ...where, readAt: null },
      data: { readAt: new Date() },
    });
    const updated = await db.notification.findFirstOrThrow({ where, select: SELECT });
    return toApi(updated);
  });
}
