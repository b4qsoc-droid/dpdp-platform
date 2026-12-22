import { getT } from '@/i18n/server';

/** One 404 for an unknown slug, an unpublished centre and a missing notice: nothing tells them apart. */
export default async function PortalNotFound() {
  const t = await getT();
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-3 px-4">
      <h1 className="text-xl font-semibold">{t('portal.notFoundTitle')}</h1>
      <p className="text-sm text-muted-foreground">{t('portal.notFoundBody')}</p>
    </main>
  );
}
