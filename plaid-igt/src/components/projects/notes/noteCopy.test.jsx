// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { formatSentence } from '@/domain/igtExport';
import { copyNote, markdownToPlain, markdownToTex } from './noteCopy.js';

const fields = {
  morphFields: ['Gloss'],
  wordFields: [],
  sentFields: ['Translation'],
  translationFields: ['Translation'],
};
const morpheme = (form, gloss) => ({
  id: form,
  metadata: { form },
  content: form,
  annotations: { Gloss: { value: gloss } },
});
const sentence = (word, forms, glosses, translation) => ({
  pieces: [
    {
      type: 'token',
      id: word,
      content: word,
      annotations: {},
      morphemes: forms.map((f, i) => morpheme(f, glosses[i])),
    },
  ],
  annotations: { Translation: { value: translation } },
});
const S1 = sentence('metola', ['me', 'tol', 'a'], ['NEG', 'come', 'PST'], 'It did not come.');
const S2 = sentence('lem', ['lem'], ['slow'], '50% slow');
const CLAIMS = [
  { claim: 'Negation is a prefix.', argument: 'See *me-*.', sentences: [S1] },
  { claim: '', argument: '', sentences: [S2] },
];

describe('copying a note', () => {
  it('numbers the examples through the note, each as Copy as IGT writes it', () => {
    const text = copyNote(CLAIMS, { format: 'plain', fields, title: 'Negation' });
    const own = (s) => formatSentence(s, fields, 'plain').split('\n');
    const [a, b] = [own(S1), own(S2)];
    expect(text).toBe(
      [
        'Negation',
        '',
        'Negation is a prefix.',
        '',
        'See me-.',
        '',
        `(1) ${a[0]}`,
        ...a.slice(1).map((l) => `    ${l}`),
        '',
        `(2) ${b[0]}`,
        ...b.slice(1).map((l) => `    ${l}`),
        '',
      ].join('\n'),
    );
  });

  it.each(['gb4e', 'expex'])('writes %s examples as Copy as IGT does', (format) => {
    const text = copyNote(CLAIMS, { format, fields, title: 'A & B' });
    expect(text.startsWith('\\section*{A \\& B}\n\n\\textbf{Negation is a prefix.}')).toBe(true);
    expect(text).toContain('See \\emph{me-}.');
    for (const s of [S1, S2]) expect(text).toContain(formatSentence(s, fields, format));
  });
});

describe('text blocks', () => {
  it('copies them in their place', () => {
    const body = [{ text: 'One *way*.' }, CLAIMS[1], { text: 'Last & least.' }];
    const plain = copyNote(body, { format: 'plain', fields });
    expect(plain.startsWith('One way.\n\n(1) lem')).toBe(true);
    expect(plain.endsWith('\n\nLast & least.\n')).toBe(true);
    const tex = copyNote(body, { format: 'gb4e', fields });
    expect(tex.startsWith('One \\emph{way}.')).toBe(true);
    expect(tex).toContain('Last \\& least.');
  });
});

describe('links', () => {
  const at = (id) => ({ row: { sentence: { id } } });
  const reads = { text: 'me_', gloss: 'NEG', document: 'Text & 1', number: 7 };
  const LINKS = {
    r1: { at: at('s2'), link: { token: 'm' }, reads },
    r2: { at: at('s2'), link: {}, reads },
    r3: { at: at('other'), link: {}, reads },
    r4: { at: null, link: { token: 'm' }, reads: { ...reads, gloss: '' } },
  };
  const body = [
    { text: 'See {r1}, {r2}, {r3}, {r4} and {r9}.' },
    { claim: '', argument: '', sentences: [{ ...S1, id: 's1' }] },
    { claim: '', argument: '', sentences: [{ ...S2, id: 's2' }] },
  ];
  const first = (format) =>
    copyNote(body, { format, fields, linkOf: (handle) => LINKS[handle] }).split('\n')[0];

  it('copies a form with its gloss, and a sentence by its example number or its place', () => {
    expect(first('plain')).toBe('See me_ ‘NEG’, (2), Text & 1 #7, me_ and {r9}.');
    expect(first('gb4e')).toBe(
      'See \\emph{me\\_} ‘NEG’, (2), Text \\& 1 \\#7, \\emph{me\\_} and \\{r9\\}.',
    );
  });
});

describe('Markdown as LaTeX', () => {
  it.each([
    ['**a** and _b_', '\\textbf{a} and \\emph{b}'],
    ['## Head & tail', '\\subsection*{Head \\& tail}'],
    ['- x\n- y', '\\begin{itemize}\n\\item x\n\\item y\n\\end{itemize}'],
    ['1. x\n2. y', '\\begin{enumerate}\n\\item x\n\\item y\n\\end{enumerate}'],
    ['> q', '\\begin{quote}\nq\n\\end{quote}'],
    ['a\n\nb', 'a\n\nb'],
    ['50% of $x_1$', '50\\% of \\$x\\_1\\$'],
    [
      '3. x\n4. y',
      '\\begin{enumerate}\n\\setcounter{enumi}{2}\n\\item x\n\\item y\n\\end{enumerate}',
    ],
    [
      '1. x\n   4. y',
      '\\begin{enumerate}\n\\item x\\begin{enumerate}\n\\setcounter{enumii}{3}\n\\item y\n\\end{enumerate}\n\\end{enumerate}',
    ],
    ['me-tol-a\n\\*tol-me-a', 'me-tol-a\\\\\n{}*tol-me-a'],
    ['- \\[b\\] is voiced', '\\begin{itemize}\n\\item {}[b] is voiced\n\\end{itemize}'],
    [
      '| a | b |\n| --- | --- |\n| \\*c | d |\n| [e] | f |',
      '\\begin{tabular}{ll}\na & b \\\\\n{}*c & d \\\\\n{}[e] & f \\\\\n\\end{tabular}',
    ],
    [
      '| -ni<br>-ne | PL |\n| --- | --- |',
      '\\begin{tabular}{ll}\n-ni -ne & PL \\\\\n\\end{tabular}',
    ],
    [
      '```\nme-tol-a\n\n  NEG\\end{verbatim}\n```',
      '\\noindent \\texttt{me-tol-a}\\\\\n\\texttt{}\\\\\n\\texttt{~~NEG\\textbackslash{}end\\{verbatim\\}}',
    ],
    ['~~always~~ usually', '\\sout{always} usually'],
    ['see [Smith 2001](https://x.y/a_b)', 'see Smith 2001 (https://x.y/a\\_b)'],
    ['https://x.y/z', 'https://x.y/z'],
    [
      '| a | b |\n| --- | --- |\n| c | d |',
      '\\begin{tabular}{ll}\na & b \\\\\nc & d \\\\\n\\end{tabular}',
    ],
  ])('%j', (markdown, tex) => {
    expect(markdownToTex(markdown)).toBe(tex);
  });
});

describe('Markdown as plain text', () => {
  it.each([
    [
      'The form \\*tol-me-a is out, \\[meto:la\\] &amp; &lt;me&gt; are fine, see tol\\_a.',
      'The form *tol-me-a is out, [meto:la] & <me> are fine, see tol_a.',
    ],
    ['**a**, _b_ and `c`', 'a, b and c'],
    ['## Head\n\ntext', 'Head\n\ntext'],
    ['a\nb\n\nc', 'a\nb\n\nc'],
    ['- x\n- y\n  - z', '- x\n- y\n  - z'],
    ['1. x\n2. y\n   more', '1. x\n2. y\n   more'],
    ['1. x\n\npara\n\n3. y\n4. z', '1. x\n\npara\n\n3. y\n4. z'],
    ['~~always~~ usually', '~~always~~ usually'],
    ['| -ni<br>-ne | PL |\n| --- | --- |', '-ni -ne\tPL'],
    ['> q\n\nr', 'q\n\nr'],
    ['[Nay](https://example.org)', 'Nay'],
    ['| a | b |\n| --- | --- |\n| c | d |', 'a\tb\nc\td'],
    ['a\n\n---\n\nb', 'a\n\nb'],
  ])('%j', (markdown, plain) => {
    expect(markdownToPlain(markdown)).toBe(plain);
  });
});
