/**
 * Notification templates. Fixed text: no workspace name, no person's name or address, no reason or
 * note text, no counts that identify anyone. A subject never carries tenant data. Content is only
 * what the recipient already owns (they were told something happened in a workspace they belong to)
 * plus a link back into the authenticated app.
 *
 * Link paths are the routes the web app is expected to serve (apps/web is not built yet).
 */
export interface Template {
  title: string;
  /** Plain-text body; `{link}` is replaced with the absolute link. */
  body: string;
  /** Path inside the application. */
  path: string;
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
    path: '/admin/support',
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
    path: '/privacy/grievances',
  },
  grievance_due_1d: {
    title: 'A grievance is due in 1 day',
    body: 'A grievance assigned to you is due for a response within 1 day. Review it here:\n{link}\n',
    path: '/privacy/grievances',
  },
  grievance_overdue: {
    title: 'A grievance is overdue and was escalated',
    body: 'A grievance has passed its due date and was escalated. Review it here:\n{link}\n',
    path: '/privacy/grievances',
  },
  request_overdue: {
    title: 'A rights request is overdue and was escalated',
    body: 'A rights request has passed its due date and was escalated. Review it here:\n{link}\n',
    path: '/privacy/requests',
  },
  /**
   * To a Data Principal (no account): says only that an update exists. The link is the privacy centre
   * path stored on the notification; the message itself is read after the person verifies their email.
   */
  portal_update: {
    title: 'You have an update from the privacy centre',
    body: 'There is an update on a request or grievance you sent. To read it, open the privacy centre and verify your email:\n{link}\n',
    path: '/p',
  },
} as const satisfies Record<string, Template>;

export type TemplateKey = keyof typeof TEMPLATES;

export function isTemplateKey(key: string): key is TemplateKey {
  return Object.hasOwn(TEMPLATES, key);
}
