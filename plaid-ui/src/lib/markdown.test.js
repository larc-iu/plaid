// @vitest-environment jsdom
//
// jsdom, not the suite's default happy-dom: this file asserts on what DOMPurify
// strips, and happy-dom's HTML parser does not reproduce the browser's tree for
// nested/invalid markup (a <div> inside a <p>, for one), which made a sanitized
// result look unsanitized. Security behavior has to be tested against a
// faithful parser or not at all.
import { describe, it, expect, beforeEach } from 'vitest';
import { markdownToSafeHtml } from './markdown.js';

let host;

// Parse the sanitized OUTPUT back into a DOM and assert on that, rather than
// on the HTML string: what matters is the tree a browser would build.
const draw = (body) => {
  host.innerHTML = `<div class="out">${markdownToSafeHtml(body)}</div>`;
  return host.querySelector('.out');
};

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
});

describe('markdownToSafeHtml', () => {
  it('renders the inline marks people actually use in a comment', () => {
    const out = draw('**bold** and *italic* and `code` and ~~struck~~');
    expect(out.querySelector('strong')?.textContent).toBe('bold');
    expect(out.querySelector('em')?.textContent).toBe('italic');
    expect(out.querySelector('code')?.textContent).toBe('code');
    expect(out.querySelector('del')?.textContent).toBe('struck');
  });

  it('renders lists, quotes and fenced code', () => {
    expect(draw('- one\n- two').querySelectorAll('li')).toHaveLength(2);
    expect(draw('> quoted').querySelector('blockquote')).not.toBeNull();
    expect(draw('```\nx = 1\n```').querySelector('pre code')?.textContent.trim()).toBe('x = 1');
  });

  it('numbers a list from where it was written to start', () => {
    const html = markdownToSafeHtml('1. a\n2. b\n\npara\n\n3. c');
    expect(html).toContain('<ol>');
    expect(html).toContain('<ol start="3">');
  });

  it('treats a single newline as a line break', () => {
    // People type comments like chat messages, not like Markdown documents.
    expect(draw('one\ntwo').querySelectorAll('br')).toHaveLength(1);
  });

  it('flows a single newline as a space when asked, for text hard-wrapped in its source', () => {
    const box = document.createElement('div');
    box.innerHTML = markdownToSafeHtml('one\ntwo\n\n- three\n  four\n- five', { breaks: false });
    expect(box.querySelectorAll('br')).toHaveLength(0);
    expect(box.querySelectorAll('li')).toHaveLength(2);
    expect(box.textContent.replace(/\s+/g, ' ').trim()).toBe('one two three four five');
  });

  it('strips script tags and event handlers', () => {
    const out = draw('hello <script>alert(1)</script> <img src=x onerror="alert(2)">');
    expect(out.querySelector('script, img, [onerror]')).toBeNull();
    expect(out.textContent).toContain('hello');
  });

  it('drops images entirely', () => {
    // An image is a fetch to an arbitrary URL every time anyone opens the
    // thread — a quiet way to learn who is reading what.
    expect(draw('![alt](https://example.com/tracker.png)').querySelector('img')).toBeNull();
  });

  it('refuses a javascript: link but keeps an ordinary one', () => {
    // The anchor survives, stripped of its href entirely — DOMPurify does not
    // rewrite the scheme, it removes the attribute.
    const bad = draw('[x](javascript:alert(1))').querySelector('a');
    expect(bad).not.toBeNull();
    expect(bad.hasAttribute('href')).toBe(false);

    const a = draw('[docs](https://example.com)').querySelector('a');
    expect(a.getAttribute('href')).toBe('https://example.com');
  });

  it('opens links in a new tab, severed from the opener', () => {
    // The editor routinely holds unsaved work; following a link must not
    // navigate away from it.
    const a = draw('[docs](https://example.com)').querySelector('a');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toContain('noopener');
  });

  it('leaves empty input alone', () => {
    expect(markdownToSafeHtml('')).toBe('');
    expect(markdownToSafeHtml(null)).toBe('');
    expect(markdownToSafeHtml('   ')).toBe('');
  });

  it('renders a GFM table, which the assistant relies on', () => {
    const out = draw('| a | b |\n| --- | --- |\n| 1 | 2 |');
    expect(out.querySelectorAll('th')).toHaveLength(2);
    expect(out.querySelectorAll('td')).toHaveLength(2);
  });

  it('keeps a task-list checkbox, disabled', () => {
    const box = draw('- [x] done').querySelector('input[type="checkbox"]');
    expect(box).not.toBeNull();
    expect(box.hasAttribute('checked')).toBe(true);
  });

  it('renders headings, which a service summary uses', () => {
    expect(draw('# Title').querySelector('h1')?.textContent).toBe('Title');
  });

  it('does not let raw HTML in a comment become markup', () => {
    const out = draw('<b>not bold</b> <div onclick="x()">nope</div>');
    expect(out.querySelector('b, div, [onclick]')).toBeNull();
  });

  // A gloss, a letter or a phoneme, which went as an unknown tag and took the
  // word with it.
  it.each([
    ['Gloss it as <SG>, not <PL>.', 'Gloss it as <SG>, not <PL>.'],
    ['<k>', '<k>'],
    ['The letters <p>, <em> and <a>', 'The letters <p>, <em> and <a>'],
    ['<style> then more', '<style> then more'],
    ['# <SG>', '<SG>'],
    ['**<SG>**', '<SG>'],
    ['`<SG>`', '<SG>'],
    ['<p dir="rtl">x <SG></p>', 'x <SG>'],
  ])('shows text in angle brackets as typed: %s', (typed, read) => {
    expect(draw(typed).textContent.trim()).toBe(read);
  });

  it('reads the Markdown after a line that is text in angle brackets', () => {
    const out = draw('<SG>\n**x**\n- <PL>');
    expect(out.querySelector('strong').textContent).toBe('x');
    expect(out.querySelector('li').textContent).toBe('<PL>');
  });

  it('keeps the tags the editor writes', () => {
    const out = draw(
      'kitab<strong>-ta</strong> <em>a</em><del>b</del>\n\n| a |\n|---|\n| b<br>c |',
    );
    expect(out.querySelector('strong').textContent).toBe('-ta');
    expect(out.querySelector('em').textContent).toBe('a');
    expect(out.querySelector('del').textContent).toBe('b');
    expect(out.querySelectorAll('td br')).toHaveLength(1);
  });

  // Direction, block by block. Everything written in this app that holds prose
  // comes through here: guideline bodies, comments, an assistant's answer, a
  // service's own summary. `dir="auto"` on each block is what lets one document
  // hold an Arabic paragraph and an English one and lay both out correctly.
  describe('text direction', () => {
    it('marks every block that holds prose', () => {
      const out = draw(
        '# Heading\n\nA paragraph.\n\n- an item\n\n> a quote\n\n| a |\n| --- |\n| 1 |',
      );
      for (const sel of ['h1', 'p', 'li', 'blockquote', 'table', 'th', 'td']) {
        expect(out.querySelector(sel)?.getAttribute('dir'), sel).toBe('auto');
      }
    });

    it('leaves a fenced block alone, because source reads one way', () => {
      const out = draw('```\nconst x = 1;\n```');
      expect(out.querySelector('pre')?.hasAttribute('dir')).toBe(false);
      expect(out.querySelector('code')?.hasAttribute('dir')).toBe(false);
    });

    it('keeps a direction the source states', () => {
      // The escape hatch for the paragraph first-strong gets wrong.
      expect(draw('<p dir="rtl">مرحبا</p>').querySelector('p')?.getAttribute('dir')).toBe('rtl');
    });

    it('does not put a direction on a link or an emphasis', () => {
      const out = draw('**bold** and [a link](https://example.org)');
      expect(out.querySelector('strong')?.hasAttribute('dir')).toBe(false);
      expect(out.querySelector('a')?.hasAttribute('dir')).toBe(false);
    });
  });

  // The assistant's prose is chrome, and what it quotes from the data is
  // language data, set in Charis.
  describe('quoted forms', () => {
    const forms = (md) => {
      const host = document.createElement('div');
      host.innerHTML = markdownToSafeHtml(md, { quotedForms: true });
      return [...host.querySelectorAll('span.font-text')].map((s) => s.textContent);
    };

    it('sets a run in double quotes or guillemets apart, and not the marks', () => {
      expect(forms('The word "хъсан" means good, as in «Ваз хъсан чида».')).toEqual([
        'хъсан',
        'Ваз хъсан чида',
      ]);
      expect(forms('Glossed \u201cyear\u201d here.')).toEqual(['year']);
    });

    it('leaves code, links, single quotes and an unpaired mark alone', () => {
      expect(forms('Run `"x"` or see [the "doc"](https://example.org).')).toEqual([]);
      expect(forms("It's glossed 'good' and 12\" long.")).toEqual([]);
    });

    it('sets a bold or italic form inside the quotes apart, and bold alone not', () => {
      const host = document.createElement('div');
      host.innerHTML = markdownToSafeHtml(
        'The word "**хъсан**" and \u00ab*Ваз*\u00bb, but **хъсан** alone and "**3**" not.',
        { quotedForms: true },
      );
      expect([...host.querySelectorAll('.font-text')].map((e) => e.textContent)).toEqual([
        'хъсан',
        'Ваз',
      ]);
      expect(host.querySelector('strong.font-text')?.textContent).toBe('хъсан');
      expect(forms('**"хъсан"**')).toEqual(['хъсан']);
    });

    it('is off unless asked for, and still sanitizes', () => {
      expect(markdownToSafeHtml('"a"')).not.toContain('font-text');
      expect(markdownToSafeHtml('"**a**"')).not.toContain('font-text');
      const host = document.createElement('div');
      host.innerHTML = markdownToSafeHtml('"<img src=x onerror=alert(1)>"', { quotedForms: true });
      expect(host.querySelector('img')).toBeNull();
    });
  });
});
