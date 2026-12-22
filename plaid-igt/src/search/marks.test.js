import { describe, expect, it } from 'vitest';
import conformance from './conformance.json';
import { compileSearch, formElements, formPattern, patternMarks } from './index.js';

const { project } = conformance.projects[0];

// Each element as its text and its number.
const numbered = (src) => patternMarks(src).map(({ text, mark }) => [text, mark]);

describe('the things a pattern looks for', () => {
  it.each([
    [
      'm[gloss="X"] m[gloss="Y"]',
      [
        ['m[gloss="X"]', 0],
        ['m[gloss="Y"]', 1],
      ],
    ],
    // A sentence or a word that is only around others is none of them.
    [
      's{ w[pos="v"], m[gloss="X"] }',
      [
        ['s', null],
        ['w[pos="v"]', 0],
        ['m[gloss="X"]', 1],
      ],
    ],
    [
      'w{ m[gloss="X"] $ } w{ ^ m[gloss="Y"] }',
      [
        ['w', null],
        ['m[gloss="X"]', 0],
        ['w', null],
        ['m[gloss="Y"]', 1],
      ],
    ],
    [
      's[!translation=/a/ & !(translation="b" | translation="c")]{ w[pos="v"], w[pos="n"] }',
      [
        ['s[!translation=/a/ & !(translation="b" | translation="c")]', null],
        ['w[pos="v"]', 0],
        ['w[pos="n"]', 1],
      ],
    ],
    [
      's[!translation & !translation.prov=machine]{ w[pos="v"] }',
      [
        ['s[!translation & !translation.prov=machine]', 0],
        ['w[pos="v"]', 1],
      ],
    ],
    [
      's[translation=/a/]{ w[pos="v"]+ }',
      [
        ['s[translation=/a/]', 0],
        ['w[pos="v"]', 1],
      ],
    ],
    [
      'w[pos="v"]{ m[gloss="X"] }@a',
      [
        ['w[pos="v"]', 0],
        ['m[gloss="X"]', 1],
      ],
    ],
    // One around something absent is, since it is what is found.
    [
      'w[pos="v"] w{ !m[gloss] }',
      [
        ['w[pos="v"]', 0],
        ['w', 1],
      ],
    ],
    // Neither is what stands under ! nor what fills a gap.
    [
      's{ w[pos="v"] w[]* w[pos="n"], !m[gloss="X"] }',
      [
        ['s', null],
        ['w[pos="v"]', 0],
        ['w[]', null],
        ['w[pos="n"]', 1],
      ],
    ],
    // Alternatives are told apart, save those of a word and of a morpheme alike.
    [
      'w[pos="v"] ( w[pos="n"] | w[form="a"] )',
      [
        ['w[pos="v"]', 0],
        ['w[pos="n"]', 1],
        ['w[form="a"]', 2],
      ],
    ],
    [
      's{ ( w[entry="a"] | m[entry="a"] ), m[gloss="X"] }',
      [
        ['s', null],
        ['w[entry="a"]', 0],
        ['m[entry="a"]', 0],
        ['m[gloss="X"]', 1],
      ],
    ],
    [
      '( w[form="a"] w[form="b"] | m[form="a"] m[form="b"] )',
      [
        ['w[form="a"]', 0],
        ['w[form="b"]', 1],
        ['m[form="a"]', 0],
        ['m[form="b"]', 1],
      ],
    ],
    // So are two ways to say where the same things stand, and no others.
    [
      '( w{ m[gloss="X"] } .. w{ m[gloss="Y"] } | w{ m[gloss="X"] .. m[gloss="Y"] } )',
      [
        ['w', null],
        ['m[gloss="X"]', 0],
        ['w', null],
        ['m[gloss="Y"]', 1],
        ['w', null],
        ['m[gloss="X"]', 0],
        ['m[gloss="Y"]', 1],
      ],
    ],
    [
      '( w[form="a"] w[form="b"] | w[form="b"] w[form="a"] )',
      [
        ['w[form="a"]', 0],
        ['w[form="b"]', 1],
        ['w[form="b"]', 2],
        ['w[form="a"]', 3],
      ],
    ],
    [
      '( w[form="a"] | m[form="b"] )',
      [
        ['w[form="a"]', 0],
        ['m[form="b"]', 1],
      ],
    ],
  ])('%s', (src, expected) => expect(numbered(src)).toEqual(expected));

  it.each([
    'm[gloss="X"]',
    's{ m[gloss="X"] }',
    'w[pos="v"]{2}',
    '( w[entry="a"] | m[entry="a"] )',
    's{ w[pos="v"], !w[pos="n"] }',
    'w[pos="v"] w[]*',
    // No hits are shown for a count, and nothing for half a pattern.
    'w[pos="v"]@a w[pos="n"] count by a.form',
    'm[gloss="X"] m[gloss=',
    '',
  ])('are not told apart in %s', (src) => expect(patternMarks(src)).toEqual([]));

  it('are placed in the text by its UTF-16 units', () => {
    const src = 'm[gloss="𐀀"] m[gloss="b"]{2}@a';
    expect(patternMarks(src).map((e) => src.slice(e.start, e.headEnd))).toEqual([
      'm[gloss="𐀀"]',
      'm[gloss="b"]',
    ]);
  });

  it('are the elements of the plan, whose rows a form knows', () => {
    const pattern = 's{ w[pos="v"] w[]* w[pos="n"], m[gloss="X"] }';
    const { elements } = compileSearch(pattern, project);
    expect(elements.map((e) => [e.start, e.mark])).toEqual(
      patternMarks(pattern).map((e) => [e.start, e.mark]),
    );
    const row = (text, kind, join) => ({
      text,
      matchType: 'exact',
      domain:
        kind === 'entry'
          ? { id: 'lexicon', kind: 'lexicon', units: ['w', 'm'] }
          : { id: kind, kind },
      join,
    });
    const rows = [
      row('a', 'entry'),
      row('b', 'token', 'with'),
      row('c', 'token', 'without'),
      row('d', 'morpheme', 'with'),
    ];
    const marks = patternMarks(formPattern(rows));
    const byRow = formElements(rows).map((of, i) => [of, marks[i].mark]);
    expect(byRow).toEqual([
      [[], null],
      [[0], 0],
      [[0], 0],
      [[1], 1],
      [[3], 2],
    ]);
  });
});
