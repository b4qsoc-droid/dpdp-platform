/**
 * @dpdp/shared-types: types generated from docs/openapi.yaml (do not edit src/generated/),
 * plus API conventions shared by server and clients.
 */
import type { components } from './generated/openapi.js';

export type { components, operations, paths, webhooks } from './generated/openapi.js';

export type Schemas = components['schemas'];
export type ErrorEnvelope = Schemas['ErrorEnvelope'];

/** Cursor pagination limits (blueprint section 15). */
export const PAGINATION = Object.freeze({ defaultLimit: 50, maxLimit: 100 });

// ---- Events (docs/events.md) ---------------------------------------------------------

export type EventType = Schemas['EventType'];

/** Every outbox event type. A test checks this list against docs/openapi.yaml and docs/events.md. */
export const EVENT_TYPES = [
  'consent.granted',
  'consent.declined',
  'consent.withdrawn',
  'notice.published',
  'privacy_request.created',
  'privacy_request.status_changed',
  'privacy_request.erasure_approved',
  'grievance.created',
  'grievance.status_changed',
  'incident.created',
  'deletion_task.completed',
  'membership.revoked',
  'report.ready',
  'evidence.invalidated',
  'report.requested',
  'tenant.created',
  'invitation.created',
  'invitation.accepted',
  'invitation.revoked',
  'tenant.suspended',
  'tenant.reactivated',
  'subscription.changed',
  'support_access.requested',
  'support_access.approved',
  'support_access.denied',
  'support_access.revoked',
  'assessment.started',
  'control.status_changed',
  'task.status_changed',
  'readiness.snapshot_created',
  'webhook.test',
  'webhook.redelivery_requested',
] as const satisfies readonly EventType[];

// Compile-time check that EVENT_TYPES covers the whole EventType enum.
type MissingEventTypes = Exclude<EventType, (typeof EVENT_TYPES)[number]>;
export const _eventTypesAreExhaustive: MissingEventTypes extends never ? true : never = true;

/** Envelope + typed `data` for each event type. */
export interface EventByType {
  'consent.granted': Schemas['ConsentGrantedEvent'];
  'consent.declined': Schemas['ConsentDeclinedEvent'];
  'consent.withdrawn': Schemas['ConsentWithdrawnEvent'];
  'notice.published': Schemas['NoticePublishedEvent'];
  'privacy_request.created': Schemas['PrivacyRequestCreatedEvent'];
  'privacy_request.status_changed': Schemas['PrivacyRequestStatusChangedEvent'];
  'privacy_request.erasure_approved': Schemas['PrivacyRequestErasureApprovedEvent'];
  'grievance.created': Schemas['GrievanceCreatedEvent'];
  'grievance.status_changed': Schemas['GrievanceStatusChangedEvent'];
  'incident.created': Schemas['IncidentCreatedEvent'];
  'deletion_task.completed': Schemas['DeletionTaskCompletedEvent'];
  'membership.revoked': Schemas['MembershipRevokedEvent'];
  'report.ready': Schemas['ReportReadyEvent'];
  'evidence.invalidated': Schemas['EvidenceInvalidatedEvent'];
  'report.requested': Schemas['ReportRequestedEvent'];
  'tenant.created': Schemas['TenantCreatedEvent'];
  'invitation.created': Schemas['InvitationCreatedEvent'];
  'invitation.accepted': Schemas['InvitationAcceptedEvent'];
  'invitation.revoked': Schemas['InvitationRevokedEvent'];
  'tenant.suspended': Schemas['TenantSuspendedEvent'];
  'tenant.reactivated': Schemas['TenantReactivatedEvent'];
  'subscription.changed': Schemas['SubscriptionChangedEvent'];
  'support_access.requested': Schemas['SupportAccessRequestedEvent'];
  'support_access.approved': Schemas['SupportAccessApprovedEvent'];
  'support_access.denied': Schemas['SupportAccessDeniedEvent'];
  'support_access.revoked': Schemas['SupportAccessRevokedEvent'];
  'assessment.started': Schemas['AssessmentStartedEvent'];
  'control.status_changed': Schemas['ControlStatusChangedEvent'];
  'task.status_changed': Schemas['TaskStatusChangedEvent'];
  'readiness.snapshot_created': Schemas['ReadinessSnapshotCreatedEvent'];
  'webhook.test': Schemas['WebhookTestEvent'];
  'webhook.redelivery_requested': Schemas['WebhookRedeliveryRequestedEvent'];
}

export type EventEnvelope<T extends EventType = EventType> = EventByType[T];

/** Schema version per event type. Bump on any breaking change to `data` (docs/events.md). */
export const EVENT_VERSIONS: Readonly<Record<EventType, number>> = Object.freeze({
  'consent.granted': 1,
  'consent.declined': 1,
  'consent.withdrawn': 1,
  'notice.published': 1,
  'privacy_request.created': 1,
  'privacy_request.status_changed': 1,
  'privacy_request.erasure_approved': 1,
  'grievance.created': 1,
  'grievance.status_changed': 1,
  'incident.created': 1,
  'deletion_task.completed': 1,
  'membership.revoked': 1,
  'report.ready': 1,
  'evidence.invalidated': 1,
  'report.requested': 1,
  'tenant.created': 1,
  'invitation.created': 1,
  'invitation.accepted': 1,
  'invitation.revoked': 1,
  'tenant.suspended': 1,
  'tenant.reactivated': 1,
  'subscription.changed': 1,
  'support_access.requested': 1,
  'support_access.approved': 1,
  'support_access.denied': 1,
  'support_access.revoked': 1,
  'assessment.started': 1,
  'control.status_changed': 1,
  'task.status_changed': 1,
  'readiness.snapshot_created': 1,
  'webhook.test': 1,
  'webhook.redelivery_requested': 1,
});
