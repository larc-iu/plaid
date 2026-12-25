// @vitest-environment jsdom
//
// jsdom, not the suite's default happy-dom: this asserts on what DOMPurify
// leaves behind, and happy-dom's parser does not reproduce the browser's tree
// for nested or invalid markup, which makes sanitized output look unsanitized.
import { describe, it, expect, afterEach } from 'vitest';
import { renderComponent, texts } from '../../test/renderComponent.jsx';
import { SafeMarkdown } from './markdown.jsx';

let mounted;
const show = async (md, className) => {
  mounted = await renderComponent(<SafeMarkdown className={className}>{md}</SafeMarkdown>);
  return mounted.container.querySelector('.md-body');
};

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

describe('SafeMarkdown', () => {
  it('renders Markdown as real markup', async () => {
    const out = await show('**bold** and a [link](https://example.com)');
    expect(out.querySelector('strong')?.textContent).toBe('bold');
    expect(out.querySelector('a')?.getAttribute('href')).toBe('https://example.com');
  });

  it('renders the GFM tables the assistant answers with', async () => {
    const out = await show('| a | b |\n| --- | --- |\n| 1 | 2 |');
    expect(texts(out, 'th')).toEqual(['a', 'b']);
    expect(texts(out, 'td')).toEqual(['1', '2']);
  });

  it('renders the headings and lists a service summary uses', async () => {
    const out = await show('# Title\n\n- one\n- two');
    expect(out.querySelector('h1')?.textContent).toBe('Title');
    expect(texts(out, 'li')).toEqual(['one', 'two']);
  });

  it('sanitizes, so a service summary or a model answer cannot inject markup', async () => {
    // The property the old react-markdown call relied on (it did not render
    // raw HTML), now provided by DOMPurify instead.
    const out = await show('hi <script>alert(1)</script><img src=x onerror="alert(2)">');
    expect(out.querySelector('script')).toBeNull();
    expect(out.querySelector('img')).toBeNull();
    expect(out.querySelector('[onerror]')).toBeNull();
    expect(out.textContent).toContain('hi');
  });

  it('opens links in a new tab, severed from the opener', async () => {
    const a = (await show('[docs](https://example.com)')).querySelector('a');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toContain('noopener');
  });

  it('keeps the caller s classes alongside the shared defaults', async () => {
    // The assistant layers Tailwind Typography over `md-body`.
    const out = await show('hi', 'prose prose-sm');
    expect(out.className).toContain('md-body');
    expect(out.className).toContain('prose');
  });

  it('shows the marked parts of a run of text, as text', async () => {
    const markText = (text) =>
      text.includes('{q1}')
        ? [
            { text: 'n = ' },
            { text: '<img src=x onerror=alert(1)>', className: 'mark', title: 'q1' },
          ]
        : null;
    mounted = await renderComponent(
      <SafeMarkdown markText={markText}>{'n = {q1}\n\n**b**'}</SafeMarkdown>,
    );
    const out = mounted.container.querySelector('.md-body');
    expect(out.querySelector('img')).toBeNull();
    expect(out.querySelector('p').textContent).toBe('n = <img src=x onerror=alert(1)>');
    expect(out.querySelector('.mark').title).toBe('q1');
    expect(out.querySelector('strong').textContent).toBe('b');
  });

  it('draws a part as a link by its name, its own parts as text, and none inside a link', async () => {
    const markText = (text) =>
      text.includes('{r1}')
        ? [
            {
              name: 'r1',
              href: '#/x',
              className: 'chip',
              parts: [{ own: true, text: '<b>me</b>' }, { text: ' x' }],
            },
          ]
        : null;
    mounted = await renderComponent(
      <SafeMarkdown markText={markText}>{'{r1}\n\n[{r1}](https://example.org)'}</SafeMarkdown>,
    );
    const [chip, inside] = mounted.container.querySelectorAll('[data-part="r1"]');
    expect([chip.tagName, chip.getAttribute('href')]).toEqual(['A', '#/x']);
    expect(chip.querySelector('bdi').textContent).toBe('<b>me</b>');
    expect(inside.tagName).toBe('SPAN');
    expect(mounted.container.querySelector('a a')).toBeNull();
  });

  it('renders nothing for empty input rather than stale markup', async () => {
    const out = await show('   ');
    expect(out.innerHTML).toBe('');
  });
});
