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

export const ROLE_LABELS: Record<string, string> = {
  CLIENT_ADMIN: 'Client admin',
  PRIVACY_OFFICER: 'Privacy officer',
  CONSULTANT: 'Consultant',
  DEPARTMENT_OWNER: 'Department owner',
  AUDITOR: 'Auditor',
};
