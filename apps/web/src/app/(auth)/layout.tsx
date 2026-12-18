import { Card, CardContent } from '@dpdp/ui';
import type { ReactNode } from 'react';
import { Brand } from '@/components/brand';

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center gap-6 px-4 py-10">
      <Brand />
      <Card>
        <CardContent className="p-6">{children}</CardContent>
      </Card>
      <p className="text-xs text-muted-foreground">
        Work in progress: this build covers sign-up, workspace creation, team invitations, the
        readiness assessment, reports and the Super Admin console. The other privacy modules are not
        built yet.
      </p>
    </main>
  );
}
