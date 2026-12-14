import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from './Markdown';

describe('Markdown', () => {
  it('draws bold text instead of showing the asterisks', () => {
    const html = renderToStaticMarkup(<Markdown text="a **negrito** aqui" />);
    expect(html).toContain('<strong>negrito</strong>');
    expect(html).not.toContain('**');
  });

  it('keeps code blocks verbatim and on their own element', () => {
    const html = renderToStaticMarkup(<Markdown text={'```sql\nALTER TABLE x;\n```'} />);
    expect(html).toContain('<pre class="md-pre"><code>ALTER TABLE x;</code></pre>');
    expect(html).not.toContain('```');
  });

  it('links only safe destinations', () => {
    const html = renderToStaticMarkup(
      <Markdown text="[ok](https://a.b) [mal](javascript:alert(1))" />,
    );
    expect(html).toContain('href="https://a.b"');
    expect(html).not.toContain('href="javascript:');
  });
});
