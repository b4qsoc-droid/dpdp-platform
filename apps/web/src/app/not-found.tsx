import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-3 px-4">
      <h1 className="text-xl font-semibold">Page not found</h1>
      <p className="text-sm text-muted-foreground">
        It does not exist, or you do not have access to it.
      </p>
      <Link className="text-sm text-primary underline" href="/">
        Go back
      </Link>
    </main>
  );
}
