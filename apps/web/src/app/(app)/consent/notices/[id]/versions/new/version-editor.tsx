'use client';

import {
  Alert,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  Select,
  Textarea,
} from '@dpdp/ui';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/field';
import { NoticeBody } from '@/components/notice-body';
import { useT } from '@/i18n/client';
import { describeError, send } from '@/lib/client-api';

type LinkKind = 'WITHDRAWAL' | 'RIGHTS' | 'GRIEVANCE' | 'BOARD' | 'OTHER';
interface LinkDraft {
  label: string;
  href: string;
  kind: LinkKind;
}
interface SectionDraft {
  heading: string;
  /** One paragraph per blank-line-separated block. */
  paragraphs: string;
  links: LinkDraft[];
}

const emptySection = (): SectionDraft => ({ heading: '', paragraphs: '', links: [] });

/** The same shape the API stores. Blank headings and paragraphs are left out of the preview too. */
function toContent(sections: SectionDraft[]) {
  return {
    sections: sections.map((s) => ({
      heading: s.heading.trim(),
      paragraphs: s.paragraphs
        .split(/\n\s*\n/)
        .map((p) => p.trim())
        .filter(Boolean),
      ...(s.links.length > 0
        ? {
            links: s.links.map((l) => ({
              label: l.label.trim(),
              href: l.href.trim(),
              kind: l.kind,
            })),
          }
        : {}),
    })),
  };
}

export function VersionEditor({
  noticeId,
  purposes,
}: {
  noticeId: string;
  purposes: { id: string; label: string }[];
}) {
  const t = useT();
  const router = useRouter();
  const [locale, setLocale] = useState('en-IN');
  const [title, setTitle] = useState('');
  const [sections, setSections] = useState<SectionDraft[]>([emptySection()]);
  const [chosen, setChosen] = useState<Record<string, { optional: boolean; order: number }>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const update = (i: number, patch: Partial<SectionDraft>) => {
    setError(null);
    setSections((all) => all.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  };
  const updateLink = (i: number, k: number, patch: Partial<LinkDraft>) =>
    update(i, { links: sections[i]!.links.map((l, m) => (m === k ? { ...l, ...patch } : l)) });

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const result = await send('POST', `/api/v1/notices/${noticeId}/versions`, {
      locale: locale.trim(),
      title: title.trim(),
      content: toContent(sections),
      purposes: Object.entries(chosen).map(([purpose_version_id, c]) => ({
        purpose_version_id,
        is_optional: c.optional,
        display_order: c.order,
      })),
    });
    setBusy(false);
    if (!result.ok) {
      setError(
        result.status === 400
          ? t('consent.notices.theServerRefusedThisContent')
          : describeError(t, result, t('consent.notices.theVersionWasNotSaved')),
      );
      return;
    }
    router.push('/consent/notices');
    router.refresh();
  }

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <form onSubmit={onSubmit} className="grid content-start gap-4" data-testid="version-editor">
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
          <Field
            id="locale"
            label={t('consent.notices.languageTag')}
            hint={t('consent.notices.forExampleEnInOr')}
          >
            <Input
              id="locale"
              value={locale}
              onChange={(e) => setLocale(e.target.value)}
              required
            />
          </Field>
          <Field id="title" label={t('consent.notices.title')}>
            <Input
              id="title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
              minLength={2}
              maxLength={200}
            />
          </Field>
        </div>

        {sections.map((s, i) => (
          <fieldset key={i} className="grid gap-3 rounded-md border p-3">
            <legend className="px-1 text-sm font-medium">
              {t('consent.notices.sectionV', { v: i + 1 })}
            </legend>
            <Field id={`h-${i}`} label={t('consent.notices.heading')}>
              <Input
                id={`h-${i}`}
                value={s.heading}
                onChange={(e) => update(i, { heading: e.target.value })}
                required
                maxLength={200}
              />
            </Field>
            <Field
              id={`p-${i}`}
              label={t('consent.notices.paragraphs')}
              hint={t('consent.notices.separateParagraphsWithABlank')}
            >
              <Textarea
                id={`p-${i}`}
                value={s.paragraphs}
                onChange={(e) => update(i, { paragraphs: e.target.value })}
                required
              />
            </Field>
            {s.links.map((l, k) => (
              <div key={k} className="grid gap-2 rounded-md bg-muted p-2">
                <Field id={`ll-${i}-${k}`} label={t('consent.notices.linkText')}>
                  <Input
                    id={`ll-${i}-${k}`}
                    value={l.label}
                    onChange={(e) => updateLink(i, k, { label: e.target.value })}
                    required
                  />
                </Field>
                <Field
                  id={`lh-${i}-${k}`}
                  label={t('consent.notices.linkAddress')}
                  hint={t('consent.notices.httpsOrAPathLike')}
                >
                  <Input
                    id={`lh-${i}-${k}`}
                    value={l.href}
                    onChange={(e) => updateLink(i, k, { href: e.target.value })}
                    required
                  />
                </Field>
                <Field id={`lk-${i}-${k}`} label={t('consent.notices.kind')}>
                  <Select
                    id={`lk-${i}-${k}`}
                    value={l.kind}
                    onChange={(e) => updateLink(i, k, { kind: e.target.value as LinkKind })}
                  >
                    <option value="WITHDRAWAL">{t('consent.notices.withdrawConsent')}</option>
                    <option value="RIGHTS">{t('consent.notices.yourRights')}</option>
                    <option value="GRIEVANCE">{t('consent.notices.grievance')}</option>
                    <option value="BOARD">{t('consent.notices.dataProtectionBoard')}</option>
                    <option value="OTHER">{t('consent.notices.other')}</option>
                  </Select>
                </Field>
                <div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => update(i, { links: s.links.filter((_, m) => m !== k) })}
                  >
                    {t('consent.notices.removeLink')}
                  </Button>
                </div>
              </div>
            ))}
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  update(i, { links: [...s.links, { label: '', href: '', kind: 'OTHER' }] })
                }
              >
                {t('consent.notices.addLink')}
              </Button>
              {sections.length > 1 ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setSections((all) => all.filter((_, j) => j !== i))}
                >
                  {t('consent.notices.removeSection')}
                </Button>
              ) : null}
            </div>
          </fieldset>
        ))}
        <div>
          <Button variant="outline" onClick={() => setSections((all) => [...all, emptySection()])}>
            {t('consent.notices.addSection')}
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">{t('consent.notices.toBeApprovedANotice')}</p>

        <fieldset className="grid gap-2 rounded-md border p-3">
          <legend className="px-1 text-sm font-medium">
            {t('consent.notices.purposesListed')}
          </legend>
          {purposes.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t('consent.notices.noApprovedPurposeVersionsYet')}
            </p>
          ) : null}
          {purposes.map((p) => {
            const c = chosen[p.id];
            return (
              <div key={p.id} className="flex flex-wrap items-center gap-3 text-sm">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={Boolean(c)}
                    onChange={(e) =>
                      setChosen((all) => {
                        const next = { ...all };
                        if (e.target.checked)
                          next[p.id] = { optional: true, order: Object.keys(all).length };
                        else delete next[p.id];
                        return next;
                      })
                    }
                  />
                  {p.label}
                </label>
                {c ? (
                  <>
                    <label className="flex items-center gap-1">
                      <span className="sr-only">
                        {t('consent.notices.requiredOrOptionalForLabel', { label: p.label })}
                      </span>
                      <Select
                        className="h-8 w-32"
                        value={c.optional ? 'optional' : 'required'}
                        onChange={(e) =>
                          setChosen((all) => ({
                            ...all,
                            [p.id]: { ...c, optional: e.target.value === 'optional' },
                          }))
                        }
                      >
                        <option value="optional">{t('consent.notices.optional')}</option>
                        <option value="required">{t('consent.notices.required')}</option>
                      </Select>
                    </label>
                    <label className="flex items-center gap-1">
                      {t('consent.notices.order')}
                      <Input
                        className="h-8 w-20"
                        type="number"
                        min={0}
                        max={1000}
                        value={c.order}
                        onChange={(e) =>
                          setChosen((all) => ({
                            ...all,
                            [p.id]: { ...c, order: Number(e.target.value) },
                          }))
                        }
                      />
                    </label>
                  </>
                ) : null}
              </div>
            );
          })}
        </fieldset>

        <div>
          <Button type="submit" disabled={busy}>
            {busy ? t('consent.notices.saving') : t('consent.notices.saveAsDraft')}
          </Button>
        </div>
      </form>

      <Card className="content-start self-start">
        <CardHeader>
          <CardTitle>{t('consent.notices.preview')}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4" aria-live="polite">
          <h2 className="text-xl font-semibold" data-testid="preview-title">
            {title || t('consent.notices.untitled')}
          </h2>
          <NoticeBody content={toContent(sections)} />
          {Object.keys(chosen).length > 0 ? (
            <ul className="grid gap-1 text-sm">
              {purposes
                .filter((p) => chosen[p.id])
                .map((p) => (
                  <li key={p.id}>
                    {p.label} ·{' '}
                    {chosen[p.id]!.optional
                      ? t('consent.notices.optional2')
                      : t('consent.notices.required2')}
                  </li>
                ))}
            </ul>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
