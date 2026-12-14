import { useMemo } from 'react';
import { parseMarkdown, type InlineSpan, type MarkdownBlock } from '@vektoris/shared-protocol';

function Spans({ spans }: { spans: InlineSpan[] }) {
  return (
    <>
      {spans.map((span, index) => {
        switch (span.type) {
          case 'code':
            return (
              <code key={index} className="md-code">
                {span.text}
              </code>
            );
          case 'strong':
            return <strong key={index}>{span.text}</strong>;
          case 'em':
            return <em key={index}>{span.text}</em>;
          case 'strike':
            return <s key={index}>{span.text}</s>;
          case 'link':
            return (
              <a
                key={index}
                href={span.href}
                target="_blank"
                rel="noreferrer noopener"
                className="md-link"
              >
                {span.text}
              </a>
            );
          default:
            return <span key={index}>{span.text}</span>;
        }
      })}
    </>
  );
}

function Block({ block }: { block: MarkdownBlock }) {
  switch (block.type) {
    case 'heading': {
      // Answers rarely go past three levels; deeper ones keep the body size.
      const Tag = (block.level <= 3 ? `h${block.level + 2}` : 'h5') as 'h3' | 'h4' | 'h5';
      return (
        <Tag className="md-heading">
          <Spans spans={block.spans} />
        </Tag>
      );
    }
    case 'code':
      return (
        <pre className="md-pre">
          <code>{block.text}</code>
        </pre>
      );
    case 'list': {
      const Tag = block.ordered ? 'ol' : 'ul';
      return (
        <Tag className="md-list" start={block.ordered ? block.start : undefined}>
          {block.items.map((item, index) => (
            <li key={index}>
              <Spans spans={item} />
            </li>
          ))}
        </Tag>
      );
    }
    case 'quote':
      return (
        <blockquote className="md-quote">
          <Spans spans={block.spans} />
        </blockquote>
      );
    case 'rule':
      return <hr className="md-rule" />;
    default:
      return (
        <p className="md-paragraph">
          <Spans spans={block.spans} />
        </p>
      );
  }
}

/**
 * An AI answer drawn as the Markdown it is written in. The parser lives in the
 * shared protocol so the phone shows the same text, and it never throws: a
 * half-written answer still renders while it streams in.
 */
export function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return (
    <div className="md">
      {blocks.map((block, index) => (
        <Block key={index} block={block} />
      ))}
    </div>
  );
}
