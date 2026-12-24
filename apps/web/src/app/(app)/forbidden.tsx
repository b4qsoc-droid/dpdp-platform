import { AccessDeniedNotice } from '@/components/access-denied';

/** HTTP 403 inside the workspace shell: a page the member's role does not include (`AccessDenied`). */
export default function WorkspaceForbidden() {
  return <AccessDeniedNotice />;
}
