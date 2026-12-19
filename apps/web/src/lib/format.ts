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
