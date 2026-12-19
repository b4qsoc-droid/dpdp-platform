import type { Schemas } from '@dpdp/shared-types';
import type { ReactNode } from 'react';

type Inline = Schemas['MarkdownInline'];
type Block = Schemas['MarkdownBlock'];

/**
 * Renders the API's parsed Markdown (DocumentPreview.blocks). Every piece of text becomes a React
 * text node, so nothing in a document can inject markup or script; a link is shown as its text
 * followed by the address in brackets and is never made clickable (documents are reviewed and
 * printed, not browsed).
 */
export function MarkdownPreview({ blocks }: { blocks: Block[] }) {
  return (
    <div className="grid gap-3 text-sm leading-6" data-testid="document-preview">
      {blocks.map((block, i) => (
        <BlockView key={i} block={block} />
      ))}
    </div>
  );
}

function BlockView({ block }: { block: Block }) {
  switch (block.t) {
    case 'heading': {
      const size = block.level === 1 ? 'text-xl' : block.level === 2 ? 'text-lg' : 'text-base';
      const content = <Inlines nodes={block.c} />;
      const cls = `${size} font-semibold`;
      if (block.level === 1) return <h2 className={cls}>{content}</h2>;
      if (block.level === 2) return <h3 className={cls}>{content}</h3>;
      return <h4 className={cls}>{content}</h4>;
    }
    case 'paragraph':
      return (
        <p>
          <Inlines nodes={block.c} />
        </p>
      );
    case 'list': {
      const items = block.items.map((item, i) => (
        <li key={i}>
          <Inlines nodes={item} />
        </li>
      ));
      return block.ordered ? (
        <ol className="list-decimal pl-6" start={block.start}>
          {items}
        </ol>
      ) : (
        <ul className="list-disc pl-6">{items}</ul>
      );
    }
    case 'quote':
      return (
        <blockquote className="border-l-2 pl-3 text-muted-foreground">
          <Inlines nodes={block.c} />
        </blockquote>
      );
    case 'code':
      return (
        <pre className="overflow-x-auto rounded-md bg-muted p-3 text-xs">
          <code>{block.v}</code>
        </pre>
      );
    case 'rule':
      return <hr />;
    case 'table':
      return (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr>
                {block.head.map((cell, i) => (
                  <th key={i} className="border px-2 py-1 font-medium">
                    <Inlines nodes={cell} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, i) => (
                    <td key={i} className="border px-2 py-1">
                      <Inlines nodes={cell} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    default:
      return null;
  }
}

function Inlines({ nodes }: { nodes: Inline[] }): ReactNode {
  return nodes.map((node, i) => {
    switch (node.t) {
      case 'text':
        return <span key={i}>{node.v}</span>;
      case 'strong':
        return (
          <strong key={i}>
            <Inlines nodes={node.c} />
          </strong>
        );
      case 'em':
        return (
          <em key={i}>
            <Inlines nodes={node.c} />
          </em>
        );
      case 'code':
        return (
          <code key={i} className="rounded bg-muted px-1 text-xs">
            {node.v}
          </code>
        );
      case 'link':
        return (
          <span key={i}>
            <Inlines nodes={node.c} />
            {node.href ? <span className="text-muted-foreground">{` (${node.href})`}</span> : null}
          </span>
        );
      default:
        return null;
    }
  });
}
