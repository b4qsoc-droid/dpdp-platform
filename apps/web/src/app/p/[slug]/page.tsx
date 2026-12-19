import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  buttonVariants,
} from '@dpdp/ui';
import Link from 'next/link';
import { S } from '@/lib/portal-strings';
import { getCentre } from './centre';

export default async function PortalHome({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const centre = await getCentre(slug);
  const base = `/p/${slug}`;
  const c = centre.privacy_contact;
  return (
    <div className="grid gap-6">
      <h1 className="text-2xl font-semibold">{centre.display_name}</h1>

      <section aria-labelledby="notices-h" className="grid gap-2">
        <h2 id="notices-h" className="text-lg font-semibold">
          {S.home.noticesTitle}
        </h2>
        {centre.notices.length === 0 ? (
          <p className="text-sm text-muted-foreground">{S.home.noticesNone}</p>
        ) : (
          <ul className="grid gap-2" data-testid="notice-list">
            {centre.notices.map((n) => (
              <li key={n.id}>
                <Link className="text-primary underline" href={`${base}/notices/${n.id}`}>
                  {n.title}
                </Link>{' '}
                <span className="text-xs text-muted-foreground">
                  {S.home.noticeMeta(n.locale, n.version)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="actions-h" className="grid gap-3">
        <h2 id="actions-h" className="text-lg font-semibold">
          {S.home.actionsTitle}
        </h2>
        <p className="text-sm text-muted-foreground">{S.home.verifyNote}</p>
        <div className="grid gap-3 sm:grid-cols-3">
          {(
            [
              ['manage_consent', S.navConsent, S.home.consentCard],
              ['privacy_request', S.navRequest, S.home.requestCard],
              ['grievance', S.navGrievance, S.home.grievanceCard],
            ] as const
          ).map(([purpose, title, text]) => (
            <Card key={purpose}>
              <CardHeader>
                <CardTitle className="text-base">{title}</CardTitle>
                <CardDescription>{text}</CardDescription>
              </CardHeader>
              <CardContent>
                <Link
                  className={buttonVariants({ variant: 'outline', size: 'sm' })}
                  href={`${base}/verify?purpose=${purpose}`}
                >
                  {title}
                </Link>
              </CardContent>
            </Card>
          ))}
        </div>
        <p className="text-sm text-muted-foreground">
          {S.home.grievanceSla(centre.grievance_sla_days)}
        </p>
      </section>

      <section aria-labelledby="contact-h" className="grid gap-1 text-sm">
        <h2 id="contact-h" className="text-lg font-semibold">
          {S.home.contactTitle}
        </h2>
        {c.name || c.email || c.phone ? (
          <p data-testid="privacy-contact">
            {[c.name, c.email, c.phone].filter(Boolean).join(' · ')}
          </p>
        ) : (
          <p>{S.home.contactNone}</p>
        )}
      </section>
    </div>
  );
}
