// @vitest-environment jsdom
//
// jsdom, not the suite's default happy-dom, for the same reason as
// `lib/markdown.test.js`: half of this file asserts on what DOMPurify keeps,
// and happy-dom's HTML parser does not reproduce the browser's tree. Under it
// a heading comes back out of `markdownToSafeHtml` with its <h2> gone, which
// reads exactly like the dialect mismatch these tests exist to catch.
import { describe, it, expect } from 'vitest';
import { flattenExtensions } from '@tiptap/core';
import {
  GUIDELINE_EXTENSIONS,
  parseMarkdown,
  roundTrip,
  serializeMarkdown,
} from './guidelineMarkdown.js';
import { markdownToSafeHtml } from '../../lib/markdown.js';

// The two properties that keep an author and a reader looking at the same
// document. Both are cheap to hold and expensive to discover the loss of:
// nothing errors when they break, the text is just quietly different.
//
//   1. ROUND TRIP. Opening a guideline and saving it without typing is
//      markdown -> Tiptap -> markdown, and that has to be the identity.
//   2. DIALECT AGREEMENT. Everything the editor can produce survives
//      `lib/markdown.js`, whose DOMPurify allowlist drops what it does not
//      know without a word.

const SAMPLES = {
  heading: '## Glossing conventions',
  deepHeading: '#### A fourth-level heading',
  bold: 'Loanwords are **not** segmented.',
  italic: 'The *ergative* is marked.',
  // Markdown reads no marker between a letter and punctuation.
  boldSuffix: 'The form kitab<strong>-ta</strong> x',
  italicBrackets: 'see<em>(a)</em>',
  strikePrefix: '<del>ka-</del>tab',
  boldItalicSuffix: 'kitab<strong><em>-ta</em></strong>',
  boldItalic: 'This is ***never*** done.',
  strike: 'We ~~used to~~ gloss it that way.',
  inlineCode: 'Write `3SG`, never `3sg`.',
  link: 'See [the Leipzig rules](https://www.eva.mpg.de/lingua/).',
  bullets: '- first\n- second\n- third',
  ordered: '1. first\n2. second\n3. third',
  nestedList: '- outer\n  - inner\n- outer again',
  blockquote: '> Ruled on 2026-03-01.',
  codeBlock: '```\nkitab-ta\nbook-DAT\n```',
  codeBlockLang: '```python\nprint("hi")\n```',
  horizontalRule: '---',
  twoParagraphs: 'First paragraph.\n\nSecond paragraph.',
  // Language data goes in these. A guideline about the ergative will have the
  // ergative in it, and a normalization slip would rewrite the author's forms.
  ipa: 'The form is /kʰa˦˨tʰ/ with aspiration.',
  combiningDiacritic: 'Compare á with the precomposed á.',
  arabicRtl: 'The citation form is كتاب, glossed "book".',
  nonLatin: 'Лезги чӀал, ქართული, 日本語.',
  zeroMorph: 'The zero morph is written ∅.',
  table: [
    '| Proto | Lezgi | Gloss   |',
    '| ----- | ----- | ------- |',
    '| \\*k   | k     | "hand"  |',
    '| \\*q   | q     | "stone" |',
  ].join('\n'),
  checklist: '- [ ] todo\n- [x] **done** and more\n  - [ ] inner\n- no box',
  numberedChecklist: '1. [x] first\n2. [ ] second',
  looseChecklist: '- [x] first\n\n  more\n- [ ] second',
  numberedCode: '1. a\n   ```\n   kitab-ta\n     book\n   ```\n2. c',
  numberedFrom: '3. three\n4. four\n   1. inner\n   2. inner\n5. five',
  numberedMarks: '1. **one** and *two*\n2. [x](https://a.org)\n   - `inner` ~~b~~\n     1. deep',
  numberedTen: '9. a\n10. b\n    - c\n11. d',
  bulletTwoLines: '- x\n  <strong>ka-</strong>tab',
  numberedTwoLines: '1. x\n   - y\n     <em>ka-</em>tab',
  numberedParagraphs: '1. one\n\n   more\n2. two',
  cellsLikeLists: '| 1.  | -   |\n| --- | --- |\n| + a | #   |',
  twoTables: 'x\n\n| a   |\n| --- |\n| b   |\n\n| c   |\n| --- |\n| d   |\n\ny',
  tablePipe: [
    '| Form \\| gloss | Note   |',
    '| ------------- | ------ |',
    '| ka\\|ta        | book   |',
    '| `x\\|y`        | \\\\\\| z |',
  ].join('\n'),
  mixed: [
    '## Translations',
    '',
    'Free translations are **idiomatic**, not literal.',
    '',
    '- Keep the punctuation the speaker used.',
    '- Do not gloss `∅` on the translation line.',
    '',
    '> Ruled on 2026-03-01.',
  ].join('\n'),
};

describe('a guideline survives being opened and saved', () => {
  for (const [name, markdown] of Object.entries(SAMPLES)) {
    it(`round-trips ${name} unchanged`, () => {
      expect(roundTrip(markdown).trim()).toBe(markdown.trim());
    });
  }

  it('round-trips an empty body, which is a guideline titled now and written later', () => {
    // The editor opens on this, and what is typed needs a paragraph to go into.
    expect(parseMarkdown('').content).toEqual([{ type: 'paragraph' }]);
    expect(roundTrip('').trim()).toBe('');
  });

  it('keeps a second line that begins with a bold prefix in its item of a list', () => {
    const html = markdownToSafeHtml(roundTrip(SAMPLES.bulletTwoLines));
    expect(html).toMatch(/<li[^>]*>x<br><strong>ka-<\/strong>tab<\/li>/);
  });

  it('is stable on a second pass, so repeated saves cannot drift', () => {
    const once = roundTrip(SAMPLES.mixed);
    expect(roundTrip(once)).toBe(once);
  });
});

describe('an item of a list with nothing in it', () => {
  it.each(['1. ', '1. a\n2. ', '1. a\n2. \n3. b', '> 1. ', '- '])(
    'opens and is kept: %j',
    (typed) => {
      const doc = parseMarkdown(typed);
      const items = JSON.stringify(doc).match(/"listItem"/g);
      expect(JSON.stringify(doc)).not.toContain('"type":"listItem","content":[]');
      expect(JSON.stringify(parseMarkdown(roundTrip(typed))).match(/"listItem"/g)).toEqual(items);
    },
  );
});

describe('the editor and the renderer describe one dialect', () => {
  // Every mark and node the configured schema can produce. Read off the
  // extensions rather than listed by hand, so adding one to
  // GUIDELINE_EXTENSIONS without checking the renderer fails here.
  const schemaNames = () => new Set(flattenExtensions(GUIDELINE_EXTENSIONS).map((e) => e.name));

  it('has no underline: markdown cannot write one and the renderer would strip it', () => {
    expect(schemaNames().has('bold')).toBe(true);
    expect(schemaNames().has('underline')).toBe(false);
  });

  // The tags `lib/markdown.js` keeps. Restated here rather than imported
  // because the point is that two independent lists agree.
  const RENDERER_KEEPS = new Set([
    'P',
    'BR',
    'STRONG',
    'EM',
    'DEL',
    'CODE',
    'PRE',
    'A',
    'UL',
    'OL',
    'LI',
    'BLOCKQUOTE',
    'H1',
    'H2',
    'H3',
    'H4',
    'H5',
    'H6',
    'HR',
    'TABLE',
    'THEAD',
    'TBODY',
    'TR',
    'TH',
    'TD',
    'INPUT',
  ]);

  for (const [name, markdown] of Object.entries(SAMPLES)) {
    it(`renders ${name} with no tag the sanitizer drops`, () => {
      const html = markdownToSafeHtml(roundTrip(markdown));
      const tags = [...html.matchAll(/<([a-z][a-z0-9]*)\b/gi)].map((m) => m[1].toUpperCase());
      expect(tags.length).toBeGreaterThan(0);
      for (const tag of tags) expect(RENDERER_KEEPS.has(tag)).toBe(true);
    });
  }

  it('keeps the words of every sample in the rendered output', () => {
    // The sanitizer dropping a tag takes its CONTENT with it for some tags, so
    // tag-checking alone would pass on an empty box. A distinctive word from
    // each sample has to come out the other side.
    const words = {
      bold: 'segmented',
      strike: 'gloss',
      link: 'Leipzig',
      codeBlock: 'kitab-ta',
      ipa: 'aspiration',
      arabicRtl: 'كتاب',
      zeroMorph: '∅',
      nonLatin: 'ქართული',
    };
    for (const [name, word] of Object.entries(words)) {
      expect(markdownToSafeHtml(roundTrip(SAMPLES[name]))).toContain(word);
    }
  });
});

const text = (words, ...marks) => ({
  type: 'text',
  text: words,
  marks: marks.map((type) => ({ type })),
});
const paragraph = (...content) => ({ type: 'paragraph', content });
const written = (...content) => serializeMarkdown({ type: 'doc', content }).trim();

describe('what is typed in the editor', () => {
  it('keeps bold, italic and strikethrough on a part of a word', () => {
    for (const [mark, tag] of [
      ['bold', 'strong'],
      ['italic', 'em'],
      ['strike', 'del'],
    ]) {
      const markdown = written(paragraph(text('kitab'), text('-ta', mark), text(' x')));
      expect(markdown).toBe(`kitab<${tag}>-ta</${tag}> x`);
      expect(markdownToSafeHtml(markdown)).toContain(`kitab<${tag}>-ta</${tag}> x`);
      expect(parseMarkdown(markdown).content[0].content[1]).toMatchObject({
        text: '-ta',
        marks: [{ type: mark }],
      });
    }
    expect(written(paragraph(text('kitab-'), text('ta', 'bold')))).toBe('kitab-**ta**');
  });
});

it('keeps the number sign a heading ends in', () => {
  const markdown = written({ type: 'heading', attrs: { level: 2 }, content: [text('Sense #')] });
  expect(markdownToSafeHtml(markdown)).toContain('>Sense #</h2>');
  expect(roundTrip(markdown).trim()).toBe(markdown);
});

it('reads a heading of two lines underlined with = as one heading', () => {
  expect(roundTrip('Two\nlines\n===').trim()).toBe('# Two lines');
});

it('keeps italic that meets a strikethrough', () => {
  const markdown = written(paragraph(text('ka-', 'italic'), text('ta', 'strike')));
  expect(markdown).toBe('<em>ka-</em>~~ta~~');
  expect(markdownToSafeHtml(markdown)).toContain('<em>ka-</em><del>ta</del>');
});

it('writes a pasted list counted in letters as a numbered list', () => {
  const item = (w) => ({ type: 'listItem', content: [paragraph(text(w))] });
  const list = {
    type: 'orderedList',
    attrs: { start: 1, type: 'a' },
    content: ['x', 'y'].map(item),
  };
  expect(written(list)).toBe('1. x\n2. y');
});

it('writes a heading of two lines as one heading', () => {
  const content = [text('one', 'bold'), { type: 'hardBreak' }, text('two')];
  expect(written({ type: 'heading', attrs: { level: 2 }, content })).toBe('## **one** two');
});

describe('a line that begins like a list, a heading or a rule', () => {
  const lines = (...typed) =>
    paragraph(
      ...typed.flatMap((line, i) => (i ? [{ type: 'hardBreak' }, text(line)] : [text(line)])),
    );

  it.each([
    ['1) mark the root'],
    ['1998. The year'],
    ['+ a'],
    ['- a'],
    ['# 3 is wrong'],
    ['-'],
    ['    four spaces'],
    ['\ta tab'],
    ['ka', '---', 'x'],
    ['ka', '==='],
    ['a', '- b'],
    ['a', '1. b', '## c'],
    ['a | b', '--- | ---'],
    ['| a |', '|---|'],
    ['> a', '```', 'b'],
  ])('%j stays a paragraph', (...typed) => {
    for (const markdown of [
      written(lines(...typed)),
      written({ type: 'bulletList', content: [{ type: 'listItem', content: [lines(...typed)] }] }),
    ]) {
      const box = document.createElement('div');
      box.innerHTML = markdownToSafeHtml(markdown);
      expect(box.querySelector('ol, ul ul, h1, h2, h3, hr, table, pre, blockquote')).toBe(null);
      const words = (s) => s.replace(/\s/g, '');
      expect(words(box.textContent)).toBe(words(typed.join('')));
      expect(roundTrip(markdown).trim()).toBe(markdown);
    }
  });
});

describe('an address with an underscore', () => {
  const hrefs = (markdown) => {
    const box = document.createElement('div');
    box.innerHTML = markdownToSafeHtml(markdown);
    return [...box.querySelectorAll('a')].map((a) => [a.getAttribute('href'), a.textContent]);
  };

  it.each([
    ['See https://en.wikipedia.org/wiki/Noun_phrase.', 'https://en.wikipedia.org/wiki/Noun_phrase'],
    ['See (https://x.org/a_b), then', 'https://x.org/a_b'],
    ['https://x.org/a_(b)', 'https://x.org/a_(b)'],
    ['at www.x.org/a_b.', 'www.x.org/a_b', 'http://www.x.org/a_b'],
    ['seehttps://x.org/a_b', 'https://x.org/a_b'],
    ['ask a_b@x.org.', 'a_b@x.org', 'mailto:a_b@x.org'],
  ])('%s', (typed, shown, href = shown) => {
    const markdown = written(paragraph(text(typed)));
    expect(hrefs(markdown)).toEqual([[href, shown]]);
    expect(roundTrip(markdown).trim()).toBe(markdown);
  });

  it('is left as it is in code', () => {
    expect(written(paragraph(text('https://x.org/a_b', 'code')))).toBe('`https://x.org/a_b`');
  });
});

it('writes a link whose address has a space as one a reader can follow', () => {
  const href = 'https://x.org/My File.pdf';
  const link = { type: 'text', text: 'the scan', marks: [{ type: 'link', attrs: { href } }] };
  const markdown = written(paragraph(text('see '), link));
  expect(markdown).toBe('see [the scan](https://x.org/My%20File.pdf)');
  expect(roundTrip(markdown).trim()).toBe(markdown);
});

describe('a checklist', () => {
  it('shows a box as a sign in the editor, and as a box to a reader', () => {
    const doc = parseMarkdown('- [x] done\n- [ ] *todo*');
    const [done, todo] = doc.content[0].content;
    expect(done.content[0].content.map((n) => n.text).join('')).toBe('☑ done');
    expect(todo.content[0].content.map((n) => n.text)).toEqual(['☐ ', 'todo']);
    const html = markdownToSafeHtml(serializeMarkdown(doc));
    expect(html.match(/type="checkbox"/g)).toHaveLength(2);
    expect(html).not.toContain('[');
  });

  it('is not made of an item that begins with a sound in brackets', () => {
    const item = { type: 'listItem', content: [paragraph(text('[x] is written kh'))] };
    const markdown = written({ type: 'bulletList', content: [item] });
    const html = markdownToSafeHtml(markdown);
    expect(html).not.toContain('checkbox');
    expect(html).toContain('[x] is written kh');
    expect(roundTrip(markdown).trim()).toBe(markdown);
  });
});

const cell = (type, ...content) => ({ type, content: [paragraph(...content)] });
const table = (header, ...rows) => ({
  type: 'table',
  content: [
    { type: 'tableRow', content: header.map((w) => cell('tableHeader', text(w))) },
    ...rows.map((row) => ({
      type: 'tableRow',
      content: row.map((w) => cell('tableCell', text(w))),
    })),
  ],
});
// The words of each cell as a reader sees them, row by row.
const rowsRead = (markdown) => {
  const box = document.createElement('div');
  box.innerHTML = markdownToSafeHtml(markdown);
  return [...box.querySelectorAll('tr')].map((tr) => [...tr.children].map((c) => c.textContent));
};

describe('a table typed in the editor', () => {
  it('keeps a cell with a "|" in it whole', () => {
    const rows = [
      ['Form|s', 'Gloss'],
      ['ka|ta', 'book'],
      ['a\\|b', 'c'],
    ];
    const markdown = written(table(...rows));
    expect(rowsRead(markdown)).toEqual(rows);
    expect(roundTrip(markdown).trim()).toBe(markdown);
  });
});

describe('a pasted table with merged cells', () => {
  const merged = (w, attrs) => ({ ...cell('tableCell', text(w)), attrs });
  const row = (...content) => ({ type: 'tableRow', content });

  it('keeps each value under its own column', () => {
    const doc = table(['Number', 'Person', 'Suffix']);
    doc.content.push(
      row(merged('SG', { rowspan: 3, colspan: 1 }), merged('1'), merged('-m')),
      row(merged('2'), merged('-n')),
      row(merged('3'), merged('-s')),
      row(merged('all', { rowspan: 1, colspan: 2 }), merged('-z')),
    );
    expect(rowsRead(written(doc))).toEqual([
      ['Number', 'Person', 'Suffix'],
      ['SG', '1', '-m'],
      ['', '2', '-n'],
      ['', '3', '-s'],
      ['all', '', '-z'],
    ]);
  });
});

describe('text outside the dialect is visible rather than lost', () => {
  it('keeps a pasted table, which without the table extension is dropped whole', () => {
    // Not a hypothetical: with StarterKit alone this input parses to an EMPTY
    // document. A linguist pasting a paradigm or a correspondence set would
    // watch it disappear with no error anywhere.
    const pasted = '| Proto | Lezgi | Gloss |\n| --- | --- |---|\n| *k | k | "hand" |';
    const once = roundTrip(pasted);
    for (const word of ['Proto', 'Lezgi', 'Gloss', '*k', 'hand']) {
      expect(once).toContain(word.replace('*', '\\*'));
    }
    // Normalized once (columns padded, a literal * escaped), then stable, so
    // saving twice does not keep rewriting the author's text.
    expect(roundTrip(once)).toBe(once);
  });

  it('keeps an image as its alt text, matching what the renderer does with one', () => {
    // `lib/markdown.js` drops images on purpose (an <img> leaks who is
    // reading). The editor agrees rather than letting someone insert one that
    // no reader will ever see.
    const doc = parseMarkdown('![a spectrogram](https://example.test/s.png)');
    expect(JSON.stringify(doc)).not.toContain('example.test');
  });
});
