import Link from 'next/link';
import { getT } from '@/i18n/server';

export default async function NotFound() {
  const t = await getT();
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-3 px-4">
      <h1 className="text-xl font-semibold">{t('notFound.title')}</h1>
      <p className="text-sm text-muted-foreground">{t('notFound.body')}</p>
      <Link className="text-sm text-primary underline" href="/">
        {t('notFound.back')}
      </Link>
    </main>
  );
}
