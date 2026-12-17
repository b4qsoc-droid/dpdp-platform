import { Alert } from '@dpdp/ui';

/** What a page shows when the API answered 403/404 for something the visitor tried to read. */
export function AccessDenied({ what }: { what: string }) {
  return (
    <Alert variant="warning" data-testid="access-denied">
      <p className="font-medium">You do not have access to {what}.</p>
      <p className="mt-1 text-muted-foreground">
        Your role in this workspace does not include it. Ask a client admin if you need it.
      </p>
    </Alert>
  );
}
