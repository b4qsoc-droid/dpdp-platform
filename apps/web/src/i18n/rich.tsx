import { Fragment, type ReactNode } from 'react';

/** Renders a message with `<tag>…</tag>` markers (not nested) through the given functions. */
export type RichTags = Readonly<Record<string, (chunks: ReactNode) => ReactNode>>;

const TAG = /<([a-z][a-z0-9]*)>([\s\S]*?)<\/\1>/g;

export function renderRich(message: string, tags: RichTags): ReactNode {
  const out: ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const m of message.matchAll(TAG)) {
    const [all, name, inner] = m;
    if (m.index > last) out.push(message.slice(last, m.index));
    const render = tags[name!];
    out.push(<Fragment key={i++}>{render ? render(inner) : inner}</Fragment>);
    last = m.index + all.length;
  }
  if (last < message.length) out.push(message.slice(last));
  return <>{out}</>;
}
