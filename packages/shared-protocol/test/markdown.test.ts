import { describe, expect, it } from 'vitest';
import { inlineText, parseInline, parseMarkdown } from '../src/index.js';

describe('parseInline', () => {
  it('turns ** into strong instead of showing the asterisks', () => {
    expect(parseInline('a **negrito** aqui')).toEqual([
      { type: 'text', text: 'a ' },
      { type: 'strong', text: 'negrito' },
      { type: 'text', text: ' aqui' },
    ]);
  });

  it('handles emphasis, strike, code and links', () => {
    expect(parseInline('*it* ~~old~~ `x*y` [site](https://a.b)')).toEqual([
      { type: 'em', text: 'it' },
      { type: 'text', text: ' ' },
      { type: 'strike', text: 'old' },
      { type: 'text', text: ' ' },
      { type: 'code', text: 'x*y' },
      { type: 'text', text: ' ' },
      { type: 'link', text: 'site', href: 'https://a.b' },
    ]);
  });

  it('leaves a lone asterisk alone', () => {
    expect(inlineText(parseInline('2 * 3 = 6'))).toBe('2 * 3 = 6');
    expect(parseInline('2 * 3 = 6')).toEqual([{ type: 'text', text: '2 * 3 = 6' }]);
  });
});

describe('parseMarkdown', () => {
  it('reads headings, paragraphs and lists', () => {
    const blocks = parseMarkdown('# Título\n\ntexto\n\n- um\n- dois');
    expect(blocks.map((block) => block.type)).toEqual(['heading', 'paragraph', 'list']);
    const list = blocks[2];
    expect(list.type === 'list' && list.items.length).toBe(2);
  });

  it('keeps fenced code verbatim, fences included only as the block', () => {
    const blocks = parseMarkdown('antes\n```sql\nSELECT 1;\n```\ndepois');
    expect(blocks).toEqual([
      { type: 'paragraph', spans: [{ type: 'text', text: 'antes' }] },
      { type: 'code', language: 'sql', text: 'SELECT 1;' },
      { type: 'paragraph', spans: [{ type: 'text', text: 'depois' }] },
    ]);
  });

  it('renders an unterminated fence while the answer still streams', () => {
    const blocks = parseMarkdown('```ts\nconst a = 1;');
    expect(blocks).toEqual([{ type: 'code', language: 'ts', text: 'const a = 1;' }]);
  });

  it('reads ordered lists with their start number and quotes', () => {
    const blocks = parseMarkdown('3. três\n4. quatro\n\n> aviso');
    expect(blocks[0]).toMatchObject({ type: 'list', ordered: true, start: 3 });
    expect(blocks[1].type).toBe('quote');
  });

  it('never throws on odd input', () => {
    for (const input of ['', '**', '```', '#', '- ', '>', '[](x)']) {
      expect(() => parseMarkdown(input)).not.toThrow();
    }
  });
});
