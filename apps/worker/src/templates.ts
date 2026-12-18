/**
 * Notification templates. Fixed text: no workspace name, no person's name or address, no reason or
 * note text, no counts that identify anyone. A subject never carries tenant data. Content is only
 * what the recipient already owns (they were told something happened in a workspace they belong to)
 * plus a link back into the authenticated app.
 *
 * Link paths are routes of apps/web (a test checks that every one of them is served).
 */
export interface Template {
  title: string;
  /** Plain-text body; `{link}` is replaced with the absolute link. */
  body: string;
  /** Path inside the application. */
  path: string;
}

/** The only suspension detail members get: a fixed category, one fixed template each. */
export const SUSPENSION_LABELS = {
  BILLING: 'billing',
  SECURITY: 'security',
  COMPLIANCE: 'compliance',
  CUSTOMER_REQUEST: 'a customer request',
  OTHER: 'another operational reason',
} as const;
export type SuspensionCategory = keyof typeof SUSPENSION_LABELS;

export function suspensionTemplateKey(category: SuspensionCategory) {
  return `workspace_suspended_${category.toLowerCase() as Lowercase<SuspensionCategory>}` as const;
}

function suspensionTemplates() {
  return Object.fromEntries(
    (Object.keys(SUSPENSION_LABELS) as SuspensionCategory[]).map((category) => [
      suspensionTemplateKey(category),
      {
        title: 'Your workspace was suspended',
        body: `Platform operations suspended your workspace (category: ${SUSPENSION_LABELS[category]}). You can still read your data and export it, but changes are paused until it is reactivated. Details:\n{link}\n`,
        path: '/workspace',
      } satisfies Template,
    ]),
  ) as Record<`workspace_suspended_${Lowercase<SuspensionCategory>}`, Template>;
}

export const TEMPLATES = {
  workspace_ready: {
    title: 'Your workspace is ready',
    body: 'Your workspace has been created and your trial has started. Sign in to continue setting it up:\n{link}\n',
    path: '/workspace',
  },
  invitation_issued: {
    title: 'A team invitation was sent',
    body: 'A team invitation was sent from your workspace. You can review pending invitations here:\n{link}\n',
    path: '/settings/team',
  },
  support_access_requested: {
    title: 'A support access request needs your decision',
    body: 'Platform support has asked for time-limited access to your workspace. Nothing happens until a workspace administrator approves it. Review the request here:\n{link}\n',
    path: '/settings/support-access',
  },
  support_access_approved: {
    title: 'Your support access request was approved',
    body: 'Your support access request was approved. The access window is limited and can be revoked at any time. Open the console here:\n{link}\n',
    path: '/admin',
  },
  trial_ending: {
    title: 'Your trial ends soon',
    body: 'Your trial is ending within three days. Review your plan here:\n{link}\n',
    path: '/settings/subscription',
  },
  support_request_lapsing: {
    title: 'A support access request will lapse soon',
    body: 'A support access request has not been decided and will lapse within hours. Review it here:\n{link}\n',
    path: '/settings/support-access',
  },
  grievance_due_7d: {
    title: 'A grievance is due in 7 days',
    body: 'A grievance assigned to you is due for a response within 7 days. Review it here:\n{link}\n',
    path: '/workspace', // ponytail: no /privacy/* screens in apps/web yet (D2 UI); switch to /privacy/grievances when they exist
  },
  grievance_due_1d: {
    title: 'A grievance is due in 1 day',
    body: 'A grievance assigned to you is due for a response within 1 day. Review it here:\n{link}\n',
    path: '/workspace', // ponytail: no /privacy/* screens in apps/web yet (D2 UI); switch to /privacy/grievances when they exist
  },
  grievance_overdue: {
    title: 'A grievance is overdue and was escalated',
    body: 'A grievance has passed its due date and was escalated. Review it here:\n{link}\n',
    path: '/workspace', // ponytail: no /privacy/* screens in apps/web yet (D2 UI); switch to /privacy/grievances when they exist
  },
  request_overdue: {
    title: 'A rights request is overdue and was escalated',
    body: 'A rights request has passed its due date and was escalated. Review it here:\n{link}\n',
    path: '/workspace', // ponytail: no /privacy/* screens in apps/web yet (D2 UI); switch to /privacy/requests when they exist
  },
  /**
   * To a Data Principal (no account): says only that an update exists. The link is the privacy centre
   * path stored on the notification; the message itself is read after the person verifies their email.
   */
  portal_update: {
    title: 'You have an update from the privacy centre',
    body: 'There is an update on a request or grievance you sent. To read it, open the privacy centre and verify your email:\n{link}\n',
    path: '/workspace', // never used: delivery.ts takes the stored privacy-centre link for a Data Principal
  },
  webhook_endpoint_disabled: {
    title: 'A webhook endpoint was disabled',
    body: 'A webhook endpoint failed repeatedly and was disabled, so it no longer receives events. Check the receiver, then enable the endpoint again. Details:\n{link}\n',
    path: '/workspace', // ponytail: no webhook settings screen in apps/web yet (API only); point it there when it exists
  },
  workspace_reactivated: {
    title: 'Your workspace was reactivated',
    body: 'Platform operations reactivated your workspace. Changes are possible again. Open it here:\n{link}\n',
    path: '/workspace',
  },
  ...suspensionTemplates(),
} as const satisfies Record<string, Template>;

export type TemplateKey = keyof typeof TEMPLATES;

export function isTemplateKey(key: string): key is TemplateKey {
  return Object.hasOwn(TEMPLATES, key);
}
