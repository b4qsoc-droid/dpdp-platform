import type { BadgeVariant } from '@dpdp/ui';

/** "IN_PROGRESS" -> "In progress". Enum values are shown as words; the API value stays the truth. */
export const humanize = (value: string | null | undefined): string => {
  if (!value) return '–';
  const words = value.replace(/[_:]/g, ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** Badge colour for the statuses the consent and privacy screens show. */
export function statusVariant(status: string): BadgeVariant {
  switch (status) {
    case 'APPROVED':
    case 'PUBLISHED':
    case 'VERIFIED':
    case 'ACTIVE':
    case 'SUCCEEDED':
    case 'RESOLVED':
    case 'CLOSED':
    case 'RESPONDED':
    case 'GRANTED':
      return 'success';
    case 'PENDING_APPROVAL':
    case 'PENDING':
    case 'RETRYING':
    case 'IDENTITY_PENDING':
    case 'ACTION_APPROVED':
      return 'warning';
    case 'FAILED':
    case 'DEAD_LETTERED':
    case 'REVOKED':
    case 'REFUSED':
    case 'RETIRED':
    case 'DISABLED':
    case 'WITHDRAWN':
    case 'DECLINED':
      return 'destructive';
    case 'EXPIRED':
      return 'attention';
    case 'IN_PROGRESS':
    case 'IN_REVIEW':
    case 'PROCESSING':
      return 'info';
    case 'SUPERSEDED':
      return 'outline';
    default:
      return 'secondary';
  }
}
