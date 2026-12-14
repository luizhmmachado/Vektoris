/**
 * The little Markdown an AI answer actually uses, parsed into blocks and
 * inline spans so both shells can draw it with their own primitives.
 *
 * It is deliberately not a full CommonMark implementation: answers are short
 * prose with code, lists and emphasis, and a parser that never throws is worth
 * more here than one that handles every corner of the specification.
 */

export type InlineSpan =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; text: string }
  | { type: 'em'; text: string }
  | { type: 'strike'; text: string }
  | { type: 'link'; text: string; href: string };

export type MarkdownBlock =
  | { type: 'paragraph'; spans: InlineSpan[] }
  | { type: 'heading'; level: number; spans: InlineSpan[] }
  | { type: 'code'; language: string; text: string }
  | { type: 'list'; ordered: boolean; start: number; items: InlineSpan[][] }
  | { type: 'quote'; spans: InlineSpan[] }
  | { type: 'rule' };

const FENCE = /^```([\w+#.-]*)\s*$/;
const CLOSING_FENCE = /^```\s*$/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const ORDERED = /^\s*(\d{1,9})[.)]\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;

/**
 * Only destinations a reader can trust are linked; anything else (`javascript:`,
 * `data:`, a relative path the app cannot resolve) is left as plain text.
 */
export function isSafeHref(href: string): boolean {
  return /^(https?:|mailto:)/i.test(href.trim());
}

/**
 * Splits one line into spans. Code is matched first and wins over emphasis,
 * so `a * b` inside backticks stays literal.
 */
export function parseInline(source: string): InlineSpan[] {
  const spans: InlineSpan[] = [];
  let text = '';
  const flush = () => {
    if (text) {
      spans.push({ type: 'text', text });
      text = '';
    }
  };
  let index = 0;
  while (index < source.length) {
    const rest = source.slice(index);

    const code = /^`([^`]+)`/.exec(rest);
    if (code) {
      flush();
      spans.push({ type: 'code', text: code[1] ?? '' });
      index += code[0].length;
      continue;
    }

    const link = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(rest);
    if (link && isSafeHref(link[2] ?? '')) {
      flush();
      spans.push({ type: 'link', text: link[1] ?? '', href: link[2] ?? '' });
      index += link[0].length;
      continue;
    }

    const strong = /^(\*\*|__)(?=\S)(.+?)(?<=\S)\1/.exec(rest);
    if (strong) {
      flush();
      spans.push({ type: 'strong', text: strong[2] ?? '' });
      index += strong[0].length;
      continue;
    }

    const strike = /^~~(?=\S)(.+?)(?<=\S)~~/.exec(rest);
    if (strike) {
      flush();
      spans.push({ type: 'strike', text: strike[1] ?? '' });
      index += strike[0].length;
      continue;
    }

    const em = /^(\*|_)(?=\S)(.+?)(?<=\S)\1/.exec(rest);
    if (em) {
      flush();
      spans.push({ type: 'em', text: em[2] ?? '' });
      index += em[0].length;
      continue;
    }

    text += source[index];
    index += 1;
  }
  flush();
  return spans;
}

/** True when the line opens a block that a paragraph cannot swallow. */
function startsBlock(line: string): boolean {
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    RULE.test(line) ||
    BULLET.test(line) ||
    ORDERED.test(line) ||
    QUOTE.test(line)
  );
}

export function parseMarkdown(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? '';

    if (!line.trim()) {
      index += 1;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !CLOSING_FENCE.test(lines[index] ?? '')) {
        body.push(lines[index] ?? '');
        index += 1;
      }
      // An unterminated fence still renders: the answer is streaming in.
      index += 1;
      blocks.push({ type: 'code', language: fence[1] ?? '', text: body.join('\n') });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: (heading[1] ?? '').length,
        spans: parseInline((heading[2] ?? '').trim()),
      });
      index += 1;
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ type: 'rule' });
      index += 1;
      continue;
    }

    const quote = QUOTE.exec(line);
    if (quote) {
      const body: string[] = [quote[1] ?? ''];
      index += 1;
      while (index < lines.length) {
        const next = QUOTE.exec(lines[index] ?? '');
        if (!next) break;
        body.push(next[1] ?? '');
        index += 1;
      }
      blocks.push({ type: 'quote', spans: parseInline(body.join(' ').trim()) });
      continue;
    }

    const bullet = BULLET.exec(line);
    const ordered = ORDERED.exec(line);
    if (bullet || ordered) {
      const isOrdered = Boolean(ordered);
      const start = ordered ? Number(ordered[1]) : 1;
      const items: InlineSpan[][] = [];
      while (index < lines.length) {
        const current = lines[index] ?? '';
        const match = isOrdered ? ORDERED.exec(current) : BULLET.exec(current);
        if (!match) break;
        const content = (isOrdered ? match[2] : match[1]) ?? '';
        // A wrapped item continues on the next line while it is indented.
        const parts = [content];
        index += 1;
        while (
          index < lines.length &&
          /^\s{2,}\S/.test(lines[index] ?? '') &&
          !startsBlock((lines[index] ?? '').trim())
        ) {
          parts.push((lines[index] ?? '').trim());
          index += 1;
        }
        items.push(parseInline(parts.join(' ')));
      }
      blocks.push({ type: 'list', ordered: isOrdered, start, items });
      continue;
    }

    const paragraph: string[] = [line.trim()];
    index += 1;
    while (
      index < lines.length &&
      (lines[index] ?? '').trim() &&
      !startsBlock(lines[index] ?? '')
    ) {
      paragraph.push((lines[index] ?? '').trim());
      index += 1;
    }
    blocks.push({ type: 'paragraph', spans: parseInline(paragraph.join('\n')) });
  }

  return blocks;
}

/** The plain text of a span run, for titles, clipboard and accessibility. */
export function inlineText(spans: InlineSpan[]): string {
  return spans.map((span) => span.text).join('');
}
