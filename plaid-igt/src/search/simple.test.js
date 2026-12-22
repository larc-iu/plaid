import { describe, expect, it } from 'vitest';
import conformance from './conformance.json';
import {
  ROWS_MAX,
  compileSearch,
  countedPlaces,
  formElements,
  formOf,
  formPattern,
  joinsFor,
  patternMarks,
  settledJoins,
  simplePattern,
} from './index.js';

const words = { kind: 'token' };
const morphemes = { kind: 'morpheme' };
const gloss = { kind: 'span', scope: 'morpheme', field: 'Gloss (en)' };
const pos = { kind: 'span', scope: 'word', field: 'pos' };
const translation = { kind: 'span', scope: 'sentence', field: 'translation' };
const lexicon = { kind: 'lexicon', units: ['w', 'm'] };
const row = (text, matchType, domain, join) => ({ text, matchType, domain, join });
const write = (...args) => simplePattern(row(...args));
const counts = (...rows) => formPattern(rows, { values: true });

describe('one row', () => {
  it('writes each way to match', () => {
    expect(write('a.b', 'contains', words)).toBe('w[form=/a\\.b/i]');
    expect(write('a "b"', 'exact', words)).toBe('w[form="a \\"b\\""]');
    expect(write('^a/b', 'regex', words)).toBe('w[form=/^a\\/b/]');
  });

  it('writes each place to look', () => {
    expect(write('x', 'exact', morphemes)).toBe('m[form="x"]');
    expect(write('x', 'exact', gloss)).toBe('m[`Gloss (en)`="x"]');
    expect(write('x', 'exact', pos)).toBe('w[pos="x"]');
    expect(write('x', 'exact', translation)).toBe('s[translation="x"]');
    expect(write('x', 'exact', lexicon)).toBe('( w[entry="x"] | m[entry="x"] )');
    expect(write('x', 'exact', { ...lexicon, units: ['w'] })).toBe('w[entry="x"]');
  });

  it('writes the frequencies', () => {
    expect(counts(row('x', 'exact', words))).toBe('w[form="x"]@a count by a.form');
    expect(counts(row('x', 'exact', gloss))).toBe('m[`Gloss (en)`="x"]@a count by a.`Gloss (en)`');
    expect(counts(row('x', 'exact', translation))).toBe(
      's[translation="x"]@a count by a.translation',
    );
    expect(counts(row('x', 'exact', lexicon))).toBe(
      '( w[entry="x"]@a | m[entry="x"]@a ) count by a.entry',
    );
  });
});

// Texts that need escapes in a quoted text, and in a regex.
const A = row('say "no"', 'exact', gloss);
const b = (join, matchType = 'contains') => row('1/2.SG', matchType, morphemes, join);

describe('rows', () => {
  it.each([
    ['same', 'w{ m[`Gloss (en)`="say \\"no\\""] m[form=/1\\/2\\.SG/i] }'],
    ['word', 'w{ m[`Gloss (en)`="say \\"no\\""] .. m[form=/1\\/2\\.SG/i] }'],
    ['across', 'w{ m[`Gloss (en)`="say \\"no\\""] $ } w{ ^ m[form=/1\\/2\\.SG/i] }'],
    ['later', 'm[`Gloss (en)`="say \\"no\\""] .. m[form=/1\\/2\\.SG/i]'],
    ['with', 's{ m[`Gloss (en)`="say \\"no\\""], m[form=/1\\/2\\.SG/i] }'],
    ['without', 's{ m[`Gloss (en)`="say \\"no\\""], !m[form=/1\\/2\\.SG/i] }'],
  ])('are joined by %s', (join, pattern) => {
    expect(formPattern([A, b(join)])).toBe(pattern);
  });

  it.each([
    ['contains', '/1\\/2\\.SG/i'],
    ['exact', '"1/2.SG"'],
    ['regex', '/1\\/2.SG/'],
  ])('match by %s in every row', (matchType, value) => {
    expect(formPattern([b(null, matchType), b('same', matchType)])).toBe(
      `w{ m[form=${value}] m[form=${value}] }`,
    );
  });

  const x = (join, domain = morphemes) => row('x', 'exact', domain, join);
  it('go on from the row above', () => {
    expect(formPattern([x(null, words), x('next', words), x('later', words)])).toBe(
      'w[form="x"] w[form="x"] .. w[form="x"]',
    );
    expect(formPattern([x(), x('word'), x('same')])).toBe(
      'w{ m[form="x"] .. m[form="x"] m[form="x"] }',
    );
    expect(formPattern([x(), x('later'), x('later')])).toBe(
      'm[form="x"] .. m[form="x"] .. m[form="x"]',
    );
    expect(formPattern([x(), x('same'), x('without'), x('same')])).toBe(
      's{ w{ m[form="x"] m[form="x"] }, !w{ m[form="x"] m[form="x"] } }',
    );
    expect(formPattern([x(), x('without'), x('word'), x('with', words)])).toBe(
      's{ m[form="x"], !w{ m[form="x"] .. m[form="x"] }, w[form="x"] }',
    );
  });

  // Later in the sentence is in a later word or later in the same one, and a
  // word around either row says which.
  it('go on later in the sentence beside rows that are in one word', () => {
    const [a, b, c] = ['a', 'b', 'c'].map((text) => (join) => row(text, 'exact', morphemes, join));
    const [ma, mb, mc] = ['a', 'b', 'c'].map((text) => `m[form="${text}"]`);
    expect(formPattern([a(), b('later'), c('same')])).toBe(
      `( w{ ${ma} } .. w{ ${mb} ${mc} } | w{ ${ma} .. ${mb} ${mc} } )`,
    );
    expect(formPattern([a(), b('across'), c('later')])).toBe(
      `( w{ ${ma} $ } w{ ^ ${mb} } .. w{ ${mc} } | w{ ${ma} $ } w{ ^ ${mb} .. ${mc} } )`,
    );
    expect(formPattern([a(), a('without'), b('later'), c('same')])).toBe(
      `s{ ${ma}, !( w{ ${ma} } .. w{ ${mb} ${mc} } ), !w{ ${ma} .. ${mb} ${mc} } }`,
    );
    // Each row has one colour, whichever way it was found.
    const rows = [a(), b('later'), c('same')];
    expect(formElements(rows)).toEqual([[], [0], [], [1], [2], [], [0], [1], [2]]);
    expect(patternMarks(formPattern(rows)).map((e) => e.mark)).toEqual(
      formElements(rows).map(([own]) => own ?? null),
    );
  });

  it('go on over the end of a word', () => {
    expect(formPattern([x(), x('word'), x('across'), x('same')])).toBe(
      'w{ m[form="x"] .. m[form="x"] $ } w{ ^ m[form="x"] m[form="x"] }',
    );
    expect(formPattern([x(), x('without'), x('across')])).toBe(
      's{ m[form="x"], !( w{ m[form="x"] $ } w{ ^ m[form="x"] } ) }',
    );
  });

  // A word or a sentence around others was written by no row, and one row over
  // the lexicon writes two elements.
  it.each([
    [
      [x(null, words), x('next', words)],
      [[0], [1]],
    ],
    [
      [x(), x('same')],
      [[], [0], [1]],
    ],
    [
      [x(), x('word'), x('across')],
      [[], [0], [1], [], [2]],
    ],
    [
      [x(), x('without'), x('with')],
      [[], [0], [2]],
    ],
    [
      [x(null, translation), x('with'), x('with', translation)],
      [[0, 2], [1]],
    ],
    [
      [x(null, lexicon), x('with')],
      [[], [0], [0], [1]],
    ],
    [
      [x(null, lexicon), x('across', lexicon)],
      [[0], [1], [], [0], [], [1]],
    ],
  ])('say which of them wrote each element: %#', (rows, wrote) => {
    expect(formElements(rows)).toEqual(wrote);
  });

  it('put a sentence field on the sentence itself', () => {
    expect(formPattern([x(null, translation), x('without')])).toBe(
      's[translation="x"]{ !m[form="x"] }',
    );
    expect(formPattern([x(), x('without', translation)])).toBe(
      's[!(translation="x")]{ m[form="x"] }',
    );
    expect(formPattern([x(null, translation), row('y', 'exact', translation, 'with')])).toBe(
      's[translation="x" & translation="y"]',
    );
  });

  it('take an entry as the unit beside it, or as either', () => {
    expect(formPattern([x(null, lexicon), x('same')])).toBe('w{ m[entry="x"] m[form="x"] }');
    expect(formPattern([x(null, lexicon), x('next', words)])).toBe('w[entry="x"] w[form="x"]');
    // Of two entries each is on a morpheme where they are in one word, and in
    // two words each is on the word or on the morpheme at the boundary.
    expect(formPattern([x(null, lexicon), x('same', lexicon)])).toBe(
      'w{ m[entry="x"] m[entry="x"] }',
    );
    expect(formPattern([x(null, lexicon), x('across', lexicon)])).toBe(
      '( w[entry="x"] w[entry="x"] | w{ m[entry="x"] $ } w{ ^ m[entry="x"] } )',
    );
    expect(formPattern([x(null, lexicon), x('later', lexicon)])).toBe(
      '( w[entry="x"] .. w[entry="x"] | m[entry="x"] .. m[entry="x"] )',
    );
    expect(formPattern([x(null, lexicon), x('without')])).toBe(
      's{ ( w[entry="x"] | m[entry="x"] ), !m[form="x"] }',
    );
  });

  // A word with the entry and a morpheme with it are both what is not there.
  it('are in a sentence with no entry on any word or morpheme', () => {
    expect(formPattern([x(null, words), x('without', lexicon)])).toBe(
      's{ w[form="x"], !w[entry="x"], !m[entry="x"] }',
    );
    expect(formPattern([x(null, lexicon), x('without', lexicon), x('across', lexicon)])).toBe(
      's{ ( w[entry="x"] | m[entry="x"] ),' +
        ' !( w[entry="x"] w[entry="x"] ), !( w{ m[entry="x"] $ } w{ ^ m[entry="x"] } ) }',
    );
  });

  it('are counted by the values of each row that is there', () => {
    expect(counts(x(), x('same'), x('without'))).toBe(
      's{ w{ m[form="x"]@a m[form="x"]@b }, !m[form="x"] } count by a.form, b.form',
    );
    expect(counts(x(null, pos), x('with', translation), x('with', translation))).toBe(
      's[translation="x" & translation="x"]{ w[pos="x"]@a }@b count by a.pos, b.translation',
    );
    expect(countedPlaces([x(), x('without'), x('with', words)])).toEqual([morphemes, words]);
  });

  it('are known again by writing them', () => {
    const rows = [A, b('without')];
    const pattern = formPattern(rows);
    expect(formOf(pattern, rows)).toEqual({ rows, values: false });
    expect(formOf(counts(...rows), rows)).toEqual({ rows, values: true });
    expect(formOf(`${pattern} count`, rows)).toBeNull();
    expect(formOf(pattern, [A, b('with')])).toBeNull();
    // Two morphemes in one word are, and side by side in any are no form's.
    const inWord = [A, b('same')];
    const [first, second] = inWord.map((own) => simplePattern(own));
    expect(formOf(`w{ ${first} ${second} }`, inWord)).toEqual({ rows: inWord, values: false });
    for (const join of ['next', 'same', 'across', 'word', 'later', 'with', 'without'])
      expect(formOf(`${first} ${second}`, [A, b(join)]), join).toBeNull();
    expect(formOf('', [])).toBeNull();
  });
});

describe('the joins a row can have', () => {
  const at = (...domains) =>
    domains.map(([domain, join]) => row('x', 'exact', domain, join ?? null));

  it('are those between units that can follow each other', () => {
    const ofMorphemes = ['same', 'across', 'word', 'later', 'with', 'without'];
    expect(joinsFor(at([gloss], [morphemes]), 1)).toEqual(ofMorphemes);
    expect(joinsFor(at([words], [pos]), 1)).toEqual(['next', 'later', 'with', 'without']);
    expect(joinsFor(at([words], [gloss]), 1)).toEqual(['with', 'without']);
    expect(joinsFor(at([translation], [translation]), 1)).toEqual(['with', 'without']);
    for (const join of ['same', 'across', 'word', 'later'])
      expect(joinsFor(at([gloss], [gloss, join], [gloss, 'same']), 2), join).toEqual(ofMorphemes);
  });

  // An entry is on a word or on a morpheme, whichever the row beside it is of.
  it('are those of the row beside a row in the lexicon', () => {
    const ofWords = ['next', 'later', 'with', 'without'];
    const ofMorphemes = ['same', 'across', 'word', 'later', 'with', 'without'];
    expect(joinsFor(at([lexicon], [words]), 1)).toEqual(ofWords);
    expect(joinsFor(at([lexicon], [gloss]), 1)).toEqual(ofMorphemes);
    expect(joinsFor(at([lexicon], [lexicon]), 1)).toEqual(ofMorphemes);
    const alone = { ...lexicon, units: ['w'] };
    expect(joinsFor(at([alone], [alone]), 1)).toEqual(ofWords);
    // A row of words after two of them has them on words.
    expect(joinsFor(at([lexicon], [lexicon, 'across'], [words, 'next']), 2)).toEqual(ofWords);
    expect(joinsFor(at([lexicon], [lexicon, 'same'], [words, 'next']), 2)).toEqual([
      'with',
      'without',
    ]);
  });

  // Each one beside rows that are in one word is a choice of two (above).
  it('are later in the sentence twice at most beside rows in one word', () => {
    const rows = at([gloss], [gloss, 'later'], [gloss, 'later'], [gloss, 'same'], [gloss, 'same']);
    expect(joinsFor(rows, 4)).toEqual(['same', 'across', 'word', 'with', 'without']);
    expect(joinsFor(at([gloss], ...Array(5).fill([gloss, 'later'])), 5)).toEqual([
      'later',
      'with',
      'without',
    ]);
  });

  it('become "in the same sentence" where the place changed under them', () => {
    const rows = at([gloss], [pos, 'same'], [gloss, 'next'], [gloss, 'word']);
    expect(settledJoins(rows).map((r) => r.join)).toEqual([null, 'with', 'with', 'word']);
  });
});

// Every pattern the form can write is one the language takes.
it('writes nothing the language refuses', () => {
  const { project } = conformance.projects[0];
  const fields = (unit) => project.fields[unit].map((f) => f.name);
  // One place of each unit, and the one of two.
  const places = [
    words,
    { kind: 'span', scope: 'morpheme', field: fields('m')[0] },
    { kind: 'span', scope: 'sentence', field: fields('s')[0] },
    lexicon,
  ];
  let written = 0;
  const check = (rows) => {
    for (const values of [false, true]) {
      const pattern = formPattern(rows, { values });
      const plan = compileSearch(pattern, project);
      expect(formElements(rows), pattern).toHaveLength(plan.elements.length);
      if (values) expect(plan.values().keys.length, pattern).toBe(countedPlaces(rows).length);
      written += 1;
    }
  };
  const grow = (rows, left) => {
    check(rows);
    if (!left) return;
    for (const domain of places) {
      const next = [...rows, row('a"/\\', 'contains', domain, 'with')];
      for (const join of joinsFor(next, rows.length))
        grow([...rows, { ...next.at(-1), join }], left - 1);
    }
  };
  for (const domain of places) grow([row('a"/\\', 'exact', domain, null)], 2);
  expect(written).toBeGreaterThan(500);
});

describe('a row for one entry of several spelled alike', () => {
  const domain = { id: 'lexicon', kind: 'lexicon', units: ['w', 'm'] };
  const one = { text: 'ka', matchType: 'exact', domain, entry: 'E1' };
  const test = 'entry="ka" & entry.id="E1"';
  it('is written with the id of the entry', () => {
    expect(formPattern([one])).toBe(`( w[${test}] | m[${test}] )`);
    expect(formPattern([one], { values: true })).toBe(
      `( w[${test}]@a | m[${test}]@a ) count by a.entry`,
    );
    const inWords = { ...one, domain: { ...domain, units: ['w'] } };
    expect(formPattern([inWords, { ...one, join: 'without' }])).toBe(
      `s{ w[${test}], !w[${test}], !m[${test}] }`,
    );
    expect(formOf(formPattern([one]), [one])).toEqual({ rows: [one], values: false });
  });
  it('is one for the text alone in any other way to match', () => {
    expect(formPattern([{ ...one, matchType: 'contains' }])).toBe(
      '( w[entry=/ka/i] | m[entry=/ka/i] )',
    );
  });
});

describe('a form with all the rows it takes', () => {
  const limits = { queryBranches: 128 };
  const target = {
    ...conformance.projects[0].project,
    entries: Array.from({ length: ROWS_MAX.hits }, (_, i) => ({ id: `E${i}` })),
    fields: {
      s: [{ id: 'translation', name: 'translation' }],
      w: [{ id: 'pos', name: 'pos' }],
      m: [{ id: 'gloss', name: 'Gloss (en)' }],
    },
  };
  const places = { words, morphemes, pos, gloss, translation, lexicon, entry: lexicon };
  // One join for every row, and the ones that make a choice of ways with others.
  const joins = [
    ...['next', 'same', 'across', 'word', 'later', 'with', 'without'].map((join) => [join]),
    ['same', 'later'],
    ['later', 'later', 'same', 'same', 'with'],
    ['across', 'later', 'word', 'later', 'same', 'without'],
  ];
  it.each(Object.keys(places).flatMap((place) => joins.map((own) => [place, own.join(', '), own])))(
    'is never too large to run: %s, %s',
    (place, _joins, own) => {
      for (const values of [false, true]) {
        const max = values ? ROWS_MAX.values : ROWS_MAX.hits;
        for (const match of ['exact', 'contains', 'regex']) {
          const all = Array.from({ length: max }, (_, i) => ({
            ...row(`x${i}`, match, places[place], own[i % own.length]),
            ...(place === 'entry' ? { entry: `E${i}` } : {}),
          }));
          const pattern = formPattern(settledJoins(all), { values });
          expect(() => compileSearch(pattern, target, { limits }), pattern).not.toThrow();
        }
      }
    },
  );
});
