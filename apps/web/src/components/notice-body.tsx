import type { Schemas } from '@dpdp/shared-types';

type Content = Schemas['NoticeContent'];

/** An absolute https URL or a path with a single leading slash: the same rule the API enforces. */
const safeHref = (href: string) => /^https:\/\/[^\s]+$/.test(href) || /^\/(?!\/)[^\s]*$/.test(href);

/**
 * Renders stored structured notice content with React elements only. Every string goes in as a text
 * child (React escapes it), so a "<script>" in the content shows as text. Used by the public privacy
 * centre and by the notice editor preview, so what an admin previews is what a visitor reads.
 * Unknown shapes render nothing rather than guessing.
 */
export function NoticeBody({ content }: { content: unknown }) {
  const sections = (content as Partial<Content> | null)?.sections;
  if (!Array.isArray(sections)) return null;
  return (
    <div className="grid gap-6" data-testid="notice-body">
      {sections.map((section, i) => (
        <section key={i} className="grid gap-2">
          <h2 className="text-lg font-semibold">{String(section?.heading ?? '')}</h2>
          {(Array.isArray(section?.paragraphs) ? section.paragraphs : []).map((p, j) => (
            <p key={j} className="whitespace-pre-line text-sm leading-relaxed">
              {String(p)}
            </p>
          ))}
          {Array.isArray(section?.links) && section.links.length > 0 ? (
            <ul className="grid gap-1 text-sm">
              {section.links.map((link, k) => (
                <li key={k}>
                  {typeof link?.href === 'string' && safeHref(link.href) ? (
                    <a
                      className="text-primary underline"
                      href={link.href}
                      rel="noopener noreferrer"
                    >
                      {String(link.label)}
                    </a>
                  ) : (
                    <span>{String(link?.label ?? '')}</span>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ))}
    </div>
  );
}
