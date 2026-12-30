import { describe, it, expect } from 'vitest';
import { buildItemIndex, linkSuggestionsForWord, suggestEntry } from './autoLink.js';
import { addPrecedent, createTally, foldLinkRows, KINDS, SLOT_LINK } from './precedent.js';

const res = (rows) => ({ results: rows });
// Project link precedent, as the editor's tally folds it.
const precedentOf = (...results) => foldLinkRows(createTally(), results);

const VOCABS = {
  v1: {
    id: 'v1',
    items: [
      { id: 'i-all', form: 'todos' },
      { id: 'i-se1', form: 'se' },
      { id: 'i-se2', form: 'se' }, // homograph: 'se' is never the only entry
      { id: 'i-prec', form: 'prec' }, // reached by precedent only
    ],
  },
};

const sentence = (tokens) => [{ tokens }];
const word = (id, content, vocabItem = null, morphemes = []) => ({
  id,
  content,
  vocabItem,
  morphemes,
});
const morph = (id, form, vocabItem = null) => ({ id, metadata: { form }, vocabItem });

// [tokenId, entry] for every suggestion in `sentences`.
const suggest = ({
  sentences,
  vocabularies = VOCABS,
  precedent = createTally(),
  ignoredCfg = null,
  morphemes = true,
}) =>
  sentences
    .flatMap((s) => s.tokens)
    .flatMap((w) => [
      ...linkSuggestionsForWord(w, {
        tally: precedent,
        items: buildItemIndex(vocabularies),
        ignoredCfg,
        morphemes,
      }),
    ])
    .map(([tokenId, s]) => [tokenId, s.vocabItemId]);

describe('the rule: most linked with no tie, else the only entry, else nothing', () => {
  it('follows precedent, an only entry and the lowercased form, and skips what is linked', () => {
    const precedent = precedentOf(res([['i-prec', null, 'nac', 'morpheme', null, null, null, 2]]));
    const sentences = sentence([
      word('w1', 'Todos'), // the only entry of the lowercased form -> i-all
      word('w2', 'se'), // two entries share 'se', no precedent -> nothing
      word('w3', 'todos', { id: 'x' }), // linked -> nothing, whoever linked it
      word('w4', 'unknown'), // nothing matches -> nothing
      word('w5', 'whole', null, [
        morph('m1', 'nac'), // precedent -> i-prec
        morph('m2', 'todos'), // the only entry -> i-all
      ]),
    ]);
    // Morphemes first, then the word; one entry may serve a word and a
    // morpheme (w1 and m2 both take 'i-all').
    expect(suggest({ sentences, precedent })).toEqual([
      ['w1', 'i-all'],
      ['m1', 'i-prec'],
      ['m2', 'i-all'],
    ]);
  });

  it('suggests nothing on a precedent tie, and does not fall through to the entries', () => {
    const precedent = precedentOf(
      res([
        ['i-se1', 'todos', null, 'word', null, null, null, 2],
        ['i-prec', 'todos', null, 'word', null, null, null, 2],
      ]),
    );
    // `todos` has one entry, i-all, but people split between two others.
    expect(suggest({ sentences: sentence([word('w1', 'todos')]), precedent })).toEqual([]);
    // Nor to the lowercased form: a tie on the exact form is the answer.
    const items = buildItemIndex({
      v1: {
        id: 'v1',
        items: [
          { id: 'i-low', form: 'se' },
          { id: 'a', form: 'x' },
          { id: 'b', form: 'y' },
        ],
      },
    });
    const tie = precedentOf(
      res([
        ['a', 'Se', null, 'word', null, null, null, 1],
        ['b', 'Se', null, 'word', null, null, null, 1],
      ]),
    );
    expect(suggestEntry('Se', KINDS.WORD, tie, items)).toBeNull();
    expect(suggestEntry('Se', KINDS.WORD, createTally(), items)).toEqual({
      vocabItemId: 'i-low',
      count: null,
    });
  });

  it('suggests nothing for several entries of one form with no precedent', () => {
    expect(suggest({ sentences: sentence([word('w1', 'se'), word('w2', 'Se')]) })).toEqual([]);
  });

  it('takes the precedent winner over the only entry, and names its count', () => {
    const precedent = precedentOf(
      res([
        ['i-prec', 'todos', null, 'word', null, null, null, 3],
        ['i-all', 'todos', null, 'word', null, null, null, 1],
      ]),
    );
    const items = buildItemIndex(VOCABS);
    expect(suggestEntry('todos', KINDS.WORD, precedent, items)).toEqual({
      vocabItemId: 'i-prec',
      count: 3,
    });
    expect(suggestEntry('todos', KINDS.WORD, createTally(), items)).toEqual({
      vocabItemId: 'i-all',
      count: null,
    });
  });

  it('a sense and the headword standing over it are not two entries', () => {
    const vocabs = {
      v1: {
        id: 'v1',
        items: [
          { id: 'i1', form: 'kwatha', metadata: {} },
          { id: 'i2', form: 'kwatha', metadata: { gloss: 'do', parent: 'i1', senseOrder: 1 } },
        ],
      },
    };
    expect(buildItemIndex(vocabs).exact.get('kwatha')).toEqual(['i2']);
    expect(suggest({ sentences: sentence([word('w1', 'kwatha')]), vocabularies: vocabs })).toEqual([
      ['w1', 'i2'],
    ]);
    // Two senses of one form are two entries: nothing.
    const two = {
      v1: {
        id: 'v1',
        items: [
          ...vocabs.v1.items,
          { id: 'i3', form: 'kwatha', metadata: { gloss: 'make', parent: 'i1', senseOrder: 2 } },
        ],
      },
    };
    expect(suggest({ sentences: sentence([word('w1', 'kwatha')]), vocabularies: two })).toEqual([]);
  });

  it('never names an entry the lexicon no longer holds, and such a count makes no tie', () => {
    const precedent = precedentOf(
      res([
        ['i-gone', 'todos', null, 'word', null, null, null, 5],
        ['i-prec', 'todos', null, 'word', null, null, null, 5],
      ]),
    );
    expect(suggest({ sentences: sentence([word('w1', 'todos')]), precedent })).toEqual([
      ['w1', 'i-prec'],
    ]);
    const gone = precedentOf(res([['i-gone', 'todos', null, 'word', null, null, null, 5]]));
    expect(suggest({ sentences: sentence([word('w1', 'todos')]), precedent: gone })).toEqual([
      ['w1', 'i-all'],
    ]);
  });

  it('follows only links a person made or confirmed: an unverified machine link is no precedent', () => {
    const run = (precedent) => suggest({ sentences: sentence([word('w1', 'todos')]), precedent });
    expect(
      run(precedentOf(res([['i-se1', null, 'todos', 'word', null, 'inferred', null, 5]]))),
    ).toEqual([['w1', 'i-all']]);
    for (const [prov, confirmed] of [
      ['inferred', 1],
      ['inferred', true],
      ['contributed', null],
    ]) {
      expect(
        run(precedentOf(res([['i-se1', null, 'todos', 'word', null, prov, confirmed, 5]]))),
      ).toEqual([['w1', 'i-se1']]);
    }
  });

  it('never suggests for a zero morph', () => {
    const vocabs = { v1: { id: 'v1', items: [{ id: 'i-zero', form: '∅' }] } };
    expect(
      suggest({
        sentences: sentence([word('w1', 'a', null, [morph('m1', 'a'), morph('m2', '∅')])]),
        vocabularies: vocabs,
      }),
    ).toEqual([]);
  });
});

describe('buildItemIndex', () => {
  it('indexes exact and casefolded forms', () => {
    const idx = buildItemIndex(VOCABS);
    expect(idx.exact.get('todos')).toEqual(['i-all']);
    expect(idx.folded.get('se')).toEqual(['i-se1', 'i-se2']);
  });
});

describe('a form written either way is one form', () => {
  // `ẹ` is U+1EB9 precomposed, or `e` plus the combining dot below U+0323.
  const PRE = `${String.fromCharCode(0x1eb9)}ja`;
  const DEC = `e${String.fromCharCode(0x0323)}ja`;
  const vocabs = { v1: { id: 'v1', items: [{ id: 'i-fish', form: PRE }] } };

  it('keys the index in NFC, whichever spelling the entry carries', () => {
    const idx = buildItemIndex({ v1: { id: 'v1', items: [{ id: 'i-fish', form: DEC }] } });
    expect(idx.exact.get(PRE)).toEqual(['i-fish']);
  });

  it('suggests a precomposed entry for a decomposed token', () => {
    expect(suggest({ sentences: sentence([word('w1', DEC)]), vocabularies: vocabs })).toEqual([
      ['w1', 'i-fish'],
    ]);
  });

  it('pools precedent for both spellings under one key', () => {
    const precedent = precedentOf(res([['i-prec', null, PRE, 'morpheme', null, null, null, 2]]));
    expect(
      suggest({
        sentences: sentence([word('w1', 'whole', null, [morph('m1', DEC)])]),
        vocabularies: { v1: { id: 'v1', items: [{ id: 'i-prec', form: 'prec' }] } },
        precedent,
      }),
    ).toEqual([['m1', 'i-prec']]);
  });
});

describe('a form in capitals that can stand for two words', () => {
  const vocab = (...forms) => ({
    v1: { id: 'v1', items: forms.map((form) => ({ id: form, form })) },
  });
  const links = (form, vocabularies) =>
    suggest({ sentences: sentence([word('w1', form)]), vocabularies }).map(([, id]) => id);

  it('is suggested the one the lexicon has, and none when it has both', () => {
    expect(links('ISI', vocab('ısı'))).toEqual(['ısı']);
    expect(links('STRASSE', vocab('straße'))).toEqual(['straße']);
    expect(links('straße', vocab('STRASSE'))).toEqual(['STRASSE']);
    expect(links('KIR', vocab('kır', 'kir'))).toEqual([]);
    expect(links('kir', vocab('kır'))).toEqual([]);
  });

  it('is suggested an entry that begins with a capital I, and the entry people linked', () => {
    expect(links('IVAN', vocab('Ivan'))).toEqual(['Ivan']);
    const tally = createTally();
    addPrecedent(tally, KINDS.WORD, 'in', SLOT_LINK, 'in');
    const items = buildItemIndex(vocab('In', 'in'));
    expect(suggestEntry('IN', KINDS.WORD, tally, items)?.vocabItemId).toBe('in');
  });
});

describe('a word form loses edge punctuation by the ignore rule', () => {
  it('suggests `derechos` for `derechos.` when a unicodePunctuation config is given', () => {
    const cfg = { type: 'unicodePunctuation', whitelist: [] };
    const vocabularies = { v1: { id: 'v1', items: [{ id: 'i-der', form: 'derechos' }] } };
    const sentences = sentence([word('w1', 'derechos.')]);
    expect(suggest({ sentences, vocabularies, ignoredCfg: cfg })).toEqual([['w1', 'i-der']]);
    expect(suggest({ sentences, vocabularies })).toEqual([]);
  });
});

describe('which entries a token may take', () => {
  it('a word never takes an affix or clitic entry, a morpheme does', () => {
    const vocabs = {
      v1: {
        id: 'v1',
        items: [
          { id: 'i-s-affix', form: 's', metadata: { morphType: 'suffix' } },
          { id: 'i-s-word', form: 's', metadata: { morphType: 'stem' } },
          { id: 'i-le', form: 'le', metadata: { morphType: 'enclitic' } },
        ],
      },
    };
    const precedent = precedentOf(res([['i-s-affix', 's', null, 'word', null, null, null, 4]]));
    expect(
      suggest({
        sentences: sentence([
          word('w1', 's'),
          word('w2', 'le'),
          word('w3', 'whole', null, [morph('m1', 's'), morph('m2', 'le')]),
        ]),
        vocabularies: vocabs,
        precedent,
      }),
    ).toEqual([
      // The word's precedent names the suffix, which it cannot take, so the
      // only entry a word may take decides.
      ['w1', 'i-s-word'],
      // w2: `le` is only an enclitic. A morpheme follows a word's link of
      // the form when morphemes never linked it.
      ['m1', 'i-s-affix'],
      ['m2', 'i-le'],
    ]);
  });

  it("a sense goes by its headword's morph type", () => {
    const vocabs = {
      v1: {
        id: 'v1',
        items: [
          { id: 'i-head', form: 'ler', metadata: { morphType: 'suffix' } },
          { id: 'i-sense', form: 'ler', metadata: { parent: 'i-head', senseOrder: 1 } },
        ],
      },
    };
    expect(buildItemIndex(vocabs).bound.has('i-sense')).toBe(true);
    expect(
      suggest({
        sentences: sentence([word('w1', 'ler'), word('w2', 'x', null, [morph('m1', 'ler')])]),
        vocabularies: vocabs,
      }),
    ).toEqual([['m1', 'i-sense']]);
  });

  it('no single token takes a phrase entry, by precedent or by form', () => {
    const vocabs = {
      v1: {
        id: 'v1',
        items: [
          { id: 'i-phr', form: 'sit', metadata: { morphType: 'phrase' } },
          { id: 'i-sit', form: 'sit', metadata: { morphType: 'stem' } },
        ],
      },
    };
    expect(buildItemIndex(vocabs).phrase.has('i-phr')).toBe(true);
    const precedent = precedentOf(res([['i-phr', 'sit', null, 'word', 'phrase', null, null, 9]]));
    expect(
      suggest({
        sentences: sentence([word('w1', 'sit'), word('w2', 'Sit')]),
        vocabularies: vocabs,
        precedent,
      }),
    ).toEqual([
      ['w1', 'i-sit'],
      ['w2', 'i-sit'],
    ]);
  });
});

describe('same-kind precedent ranks homonyms', () => {
  it('a word follows what words linked, a morpheme what morphemes linked', () => {
    const precedent = precedentOf(
      res([
        ['i-se2', 'se', null, 'word', null, null, null, 3],
        ['i-se1', 'whole', 'se', 'morpheme', null, null, null, 9],
      ]),
    );
    expect(
      suggest({
        sentences: sentence([word('w1', 'se'), word('w2', 'whole', null, [morph('m1', 'se')])]),
        precedent,
      }),
    ).toEqual([
      ['w1', 'i-se2'],
      ['m1', 'i-se1'],
    ]);
  });

  it('falls back to precedent of any kind', () => {
    const fromMorphemes = precedentOf(
      res([['i-se2', 'whole', 'se', 'morpheme', null, null, null, 9]]),
    );
    expect(suggest({ sentences: sentence([word('w1', 'se')]), precedent: fromMorphemes })).toEqual([
      ['w1', 'i-se2'],
    ]);
  });
});

describe('one chip, not two', () => {
  it('a single-morpheme word gets nothing when its morpheme is suggested or linked', () => {
    expect(
      suggest({ sentences: sentence([word('w1', 'todos', null, [morph('m1', 'todos')])]) }),
    ).toEqual([['m1', 'i-all']]);
    expect(
      suggest({
        sentences: sentence([word('w1', 'todos', null, [morph('m1', 'se', { id: 'i-se2' })])]),
      }),
    ).toEqual([]);
  });

  it("a linked word's only morpheme gets nothing when it is the word over again", () => {
    expect(
      suggest({
        sentences: sentence([
          word('w1', 'todos', { id: 'i-all' }, [
            { id: 'virtual:w1', virtual: true, content: 'todos', metadata: {}, vocabItem: null },
          ]),
          word('w2', 'todos', { id: 'i-all' }, [morph('m2', 'todos')]),
          // Of another form (a root under a word-list entry): suggested.
          word('w3', 'todoss', { id: 'i-word' }, [morph('m3', 'todos')]),
          // Several morphemes: each as any morpheme.
          word('w4', 'todosprec', { id: 'i-all' }, [morph('m4', 'todos'), morph('m5', 'prec')]),
        ]),
      }),
    ).toEqual([
      ['m3', 'i-all'],
      ['m4', 'i-all'],
      ['m5', 'i-prec'],
    ]);
  });

  it('a word with several morphemes may be suggested the entry one of them is', () => {
    expect(
      suggest({
        sentences: sentence([
          word('w1', 'todos', null, [morph('m1', 'todos'), morph('m2', 'prec')]),
        ]),
      }),
    ).toEqual([
      ['m1', 'i-all'],
      ['m2', 'i-prec'],
      ['w1', 'i-all'],
    ]);
  });

  it('with morphemes hidden, suggests on words only, and a word showing its morpheme’s link is linked', () => {
    const sentences = sentence([
      word('w1', 'todos', null, [morph('m1', 'todos')]),
      word('w2', 'todos', null, [morph('m2', 'todos', { id: 'i-prec' })]),
      word('w3', 'todosse', null, [morph('m3', 'todos'), morph('m4', 'prec')]),
    ]);
    expect(suggest({ sentences, morphemes: false })).toEqual([['w1', 'i-all']]);
  });
});

describe('linkSuggestionsForWord', () => {
  it('names each suggestion by token, with its form, kind and count', () => {
    const precedent = precedentOf(res([['i-prec', null, 'nac', 'morpheme', null, null, null, 2]]));
    const out = linkSuggestionsForWord(word('w1', 'x', null, [morph('m1', 'nac')]), {
      tally: precedent,
      items: buildItemIndex(VOCABS),
    });
    expect([...out]).toEqual([
      ['m1', { vocabItemId: 'i-prec', count: 2, form: 'nac', kind: KINDS.MORPHEME }],
    ]);
  });
});
