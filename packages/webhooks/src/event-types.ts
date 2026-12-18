import type { EventType } from '@dpdp/shared-types';

/**
 * The events a customer may subscribe an endpoint to: the `Webhook: yes` rows of docs/events.md. A
 * test compares this list with that table, so adding an event there without adding it here fails.
 */
export const WEBHOOK_EVENT_TYPES = [
  'consent.granted',
  'consent.declined',
  'consent.withdrawn',
  'notice.published',
  'privacy_request.created',
  'privacy_request.status_changed',
  'grievance.created',
  'grievance.status_changed',
] as const satisfies readonly EventType[];

export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

/** `webhook.test` is delivered to one endpoint on request; nobody subscribes to it. */
export const TEST_EVENT: EventType = 'webhook.test';
export const REDELIVERY_EVENT: EventType = 'webhook.redelivery_requested';

export const isSubscribable = (type: string): type is WebhookEventType =>
  (WEBHOOK_EVENT_TYPES as readonly string[]).includes(type);
