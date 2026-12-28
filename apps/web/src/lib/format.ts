/** Dates are shown in UTC with the zone named, so a screenshot or a report is unambiguous. */
const date = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });
const dateTime = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'UTC',
});

export const formatDate = (iso: string | null | undefined) =>
  iso ? `${date.format(new Date(iso))} UTC` : '–';
export const formatDateTime = (iso: string | null | undefined) =>
  iso ? `${dateTime.format(new Date(iso))} UTC` : '–';

/** Message keys for membership roles (messages/en.json `labels.role`). */
export const ROLE_LABEL_KEY: Record<string, string> = {
  CLIENT_ADMIN: 'labels.role.CLIENT_ADMIN',
  PRIVACY_OFFICER: 'labels.role.PRIVACY_OFFICER',
  CONSULTANT: 'labels.role.CONSULTANT',
  DEPARTMENT_OWNER: 'labels.role.DEPARTMENT_OWNER',
  AUDITOR: 'labels.role.AUDITOR',
};

/** The role's name in the UI language; an unknown role is shown as its code. */
export const roleLabel = (t: (key: string) => string, role: string): string => {
  const key = ROLE_LABEL_KEY[role];
  return key ? t(key) : role;
};

/** Message keys for platform staff roles (`labels.platformRole`), shown in the console header. */
export const PLATFORM_ROLE_LABEL_KEY: Record<string, string> = {
  SUPER_ADMIN: 'labels.platformRole.SUPER_ADMIN',
  OPERATOR: 'labels.platformRole.OPERATOR',
  SUPPORT: 'labels.platformRole.SUPPORT',
};

export const platformRoleLabel = (t: (key: string) => string, role: string): string => {
  const key = PLATFORM_ROLE_LABEL_KEY[role];
  return key ? t(key) : role;
};

/** Message keys for the channels of notices, requests and grievances (`labels.channel`). */
export const CHANNEL_LABEL_KEY: Record<string, string> = {
  WEB: 'labels.channel.WEB',
  MOBILE_APP: 'labels.channel.MOBILE_APP',
  EMAIL: 'labels.channel.EMAIL',
  SMS: 'labels.channel.SMS',
  PAPER: 'labels.channel.PAPER',
  IN_PERSON: 'labels.channel.IN_PERSON',
  OTHER: 'labels.channel.OTHER',
  PRIVACY_CENTRE: 'labels.channel.PRIVACY_CENTRE',
  API: 'labels.channel.API',
  PHONE: 'labels.channel.PHONE',
  POST: 'labels.channel.POST',
};

/** A channel in words ("SMS", "Mobile app"); a value this table does not know is shown as sent. */
export const channelLabel = (t: (key: string) => string, channel: string): string => {
  const key = CHANNEL_LABEL_KEY[channel];
  return key ? t(key) : channel;
};

/** Notes the system writes on a control's history (not typed by a person), in words. */
export const SYSTEM_NOTE_LABEL_KEY: Record<string, string> = {
  assessment_started: 'controls.systemNote.assessment_started',
  approval_withdrawn: 'controls.systemNote.approval_withdrawn',
};

export const historyNote = (t: (key: string) => string, note: string): string => {
  const key = SYSTEM_NOTE_LABEL_KEY[note];
  return key ? t(key) : note;
};
