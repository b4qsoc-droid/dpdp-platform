import type { ReactNode } from 'react';
import { AppShell } from '@/components/app-shell';
import { requireWorkspace } from '@/lib/session';

export default async function WorkspaceLayout({ children }: { children: ReactNode }) {
  const workspace = await requireWorkspace();
  return <AppShell workspace={workspace}>{children}</AppShell>;
}
