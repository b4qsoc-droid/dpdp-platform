import { getT } from '@/i18n/server';
export default async function Loading() {
  const t = await getT();
  return (
    <p role="status" className="text-sm text-muted-foreground">
      {t('privacy.shared.loading')}
    </p>
  );
}
