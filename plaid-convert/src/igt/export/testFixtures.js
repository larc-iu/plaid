// Shared fixtures for the export serializer tests. A minimal igtDoc-shaped
// object is enough: the serializers only touch .document, .body, and
// .sortedSentences (see plainTextDoc.js / flextext.js).

const span = (v) => ({ value: v });

export const makeSentence = ({ begin, end, tokens, annotations = {}, pieces = null }) => ({
  id: `s-${begin}`,
  begin,
  end,
  annotations,
  tokens,
  pieces: pieces ?? tokens.map((t) => ({ type: 'token', ...t })),
});

// "perros corren." with a Translit orthography, POS word field, Gloss morph
// field, Translation/Note sentence fields, an enclitic, a linked vocab item,
// and a trailing punctuation gap. Options: `alignmentTokens` (time-alignment
// layer tokens) and `mediaUrl` for the timing/media tests.
export function makeFixtureDoc({ alignmentTokens = [], mediaUrl = null } = {}) {
  const tokens = [
    {
      id: 'w1',
      begin: 0,
      end: 6,
      content: 'perros',
      metadata: {},
      orthographies: { Translit: 'perros-translit' },
      annotations: { POS: span('NOUN') },
      vocabItem: null,
      morphemes: [
        {
          id: 'm1',
          begin: 0,
          end: 5,
          content: 'perro',
          metadata: { form: 'perro', morphType: 'stem' },
          // The derived type (plaid-ui morphemeMorphType): the entry's, else
          // the token's own known type.
          morphType: 'stem',
          annotations: { Gloss: span('dog') },
          vocabItem: { id: 'v1', form: 'perro', metadata: {} },
        },
        {
          id: 'm2',
          begin: 5,
          end: 6,
          content: 's',
          metadata: { form: 's', morphType: 'enclitic' },
          morphType: 'enclitic',
          annotations: { Gloss: span('PL') },
          vocabItem: null,
        },
      ],
    },
    {
      id: 'w2',
      begin: 7,
      end: 13,
      content: 'corren',
      metadata: {},
      orthographies: { Translit: '' },
      annotations: { POS: span('VERB') },
      vocabItem: null,
      morphemes: [],
    },
  ];
  const sentence = makeSentence({
    begin: 0,
    end: 14,
    tokens,
    annotations: { Translation: span('The dogs run.'), Note: span('') },
    pieces: [
      { type: 'token', ...tokens[0] },
      { type: 'gap', content: ' ', isToken: false },
      { type: 'token', ...tokens[1] },
      { type: 'gap', content: '.', isToken: false },
    ],
  });
  return {
    document: {
      id: 'd1',
      name: 'Test & Doc',
      mediaUrl,
      metadata: { Source: 'Field notes', Genre: 'narrative' },
    },
    body: 'perros corren.',
    sortedSentences: [sentence],
    alignmentTokens,
  };
}

/**
 * The fixture document with a sentence per word of `words` (one, two, three
 * by default), each the fixture's sentence under its own id and translation,
 * and links between them as `[sourceIndex, targetIndex, label]`.
 */
export function makeLinkedFixtureDoc(links = [], words = ['one', 'two', 'three']) {
  const doc = makeFixtureDoc();
  const [base] = doc.sortedSentences;
  const span = (value) => ({ id: `sp-${value}`, value, metadata: {} });
  doc.sortedSentences = words.map((word) => ({
    ...base,
    id: `s-${word}`,
    annotations: { ...base.annotations, Translation: span(`Sentence ${word}.`) },
  }));
  doc.sentenceLinks = links.map(([a, b, label], i) => ({
    id: `r-${i}`,
    source: doc.sortedSentences[a].id,
    target: doc.sortedSentences[b].id,
    label,
  }));
  return doc;
}

/**
 * A document of `n` one-word sentences ("ab", one per line), each a
 * time-aligned segment of its own, the speakers taking turns: for the
 * exports' timing on a long document.
 */
export function makeLongAlignedDoc(n) {
  const sentences = [];
  const alignmentTokens = [];
  for (let i = 0; i < n; i += 1) {
    const begin = i * 3;
    const word = { id: `w${i}`, begin, end: begin + 2, content: 'ab', metadata: {} };
    Object.assign(word, { orthographies: {}, annotations: {}, vocabItem: null, morphemes: [] });
    sentences.push({ ...makeSentence({ begin, end: begin + 2, tokens: [word] }), id: `s${i}` });
    alignmentTokens.push(makeAlignmentToken(`a${i}`, begin, begin + 2, i, i + 0.5, `S${i % 2}`));
  }
  return {
    document: { id: 'd1', name: 'Long', mediaUrl: null, metadata: {} },
    body: 'ab\n'.repeat(n),
    sortedSentences: sentences,
    alignmentTokens,
  };
}

/** A time-alignment token: char extent + {timeBegin, timeEnd} (seconds),
 * plus the optional diarization speaker the .eaf export splits tiers on. */
export const makeAlignmentToken = (id, begin, end, timeBegin, timeEnd, speaker = null) => ({
  id,
  begin,
  end,
  metadata: speaker ? { timeBegin, timeEnd, speaker } : { timeBegin, timeEnd },
});

export const FULL_SELECTION = {
  orthographies: ['Translit'],
  wordFields: ['POS'],
  morphFields: ['Gloss'],
  sentFields: ['Translation', 'Note'],
  numberSentences: true,
  includeHeader: true,
};

export const FLEXTEXT_OPTIONS = {
  langs: {
    baseline: 'spa',
    analysis: 'en',
    orthographies: { Translit: 'spa-x-translit' },
    fieldOverrides: {},
  },
  fieldMap: {
    sentence: { Translation: 'gls', Note: 'note' },
    word: { POS: 'pos' },
    morpheme: { Gloss: 'gls' },
  },
  metadataMap: { Source: { type: 'source' } },
  citationForms: true,
};

const nativeRole = (r) => ({ plaid: { role: r } });

// A raw document exercising every loss trap. Morphemes are full-width (same
// extent as their word, ordered by precedence) per the IGT data model; the
// segment text lives in metadata.form. Body: "perros corren. extra" with the
// sentence covering [0,14) and 'extra' [15,20) outside it.
export function makeNativeRaw() {
  return {
    id: 'doc1',
    name: 'Doc One',
    version: 7,
    metadata: { Source: 'notes', importDone: true, custom: { k: 1 } }, // trap (a), and an import's mark the archive leaves out
    textLayers: [
      {
        id: 'tl1',
        config: nativeRole('baseline'),
        text: { id: 'text1', body: 'perros corren. extra', metadata: { lang: 'es' } },
        tokenLayers: [
          {
            id: 'wl',
            config: { ...nativeRole('word'), igt: { orthographies: [{ name: 'Translit' }] } },
            tokens: [
              {
                id: 'w1',
                begin: 0,
                end: 6,
                metadata: { 'orthog:Translit': 'pt', 'orthog:Other': 'u', custom: 'x' },
              },
              { id: 'w2', begin: 7, end: 13, metadata: {} },
              { id: 'w3', begin: 15, end: 20, metadata: { stray: true } }, // outside the sentence — trap (f)
            ],
            spanLayers: [
              {
                id: 'slPOS',
                name: 'POS',
                config: { igt: { scope: 'Word' } },
                spans: [
                  {
                    id: 'sp1',
                    tokens: ['w1'],
                    value: 'NOUN',
                    metadata: { prov: 'inferred', provConfirmed: true },
                  },
                ],
              },
              {
                id: 'slPhrase',
                name: 'Phrase',
                config: { igt: { scope: 'Word' } },
                spans: [{ id: 'sp2', tokens: ['w1', 'w2'], value: 'NP' }], // one span, two tokens — trap (h)
              },
              {
                id: 'slMystery',
                name: 'Mystery',
                config: {}, // no scope: invisible to the derived view
                spans: [{ id: 'sp3', tokens: ['w1'], value: '?' }],
              },
            ],
            vocabs: [
              {
                id: 'vocab1',
                name: 'Lex',
                vocabLinks: [
                  {
                    id: 'l1',
                    tokens: ['m1'],
                    vocabItem: { id: 'item1', form: 'perro' },
                    metadata: { prov: 'inferred', provSource: 'flex-import' },
                  },
                  { id: 'l2', tokens: ['m1'], vocabItem: { id: 'item2' } }, // second link on m1 — trap (b)
                  {
                    id: 'l3',
                    tokens: ['w1', 'w2'],
                    vocabItem: { id: 'item3' },
                    metadata: { note: 'multi' },
                  }, // trap (b)
                ],
              },
            ],
          },
          {
            id: 'sl',
            config: nativeRole('sentence'),
            tokens: [{ id: 's1', begin: 0, end: 14, metadata: { speaker: 'A' } }],
            spanLayers: [
              {
                id: 'slTr',
                name: 'Translation',
                config: { igt: { scope: 'Sentence' } },
                spans: [
                  { id: 'sp4', tokens: ['s1'], value: 'The dogs run.' },
                  { id: 'sp5', tokens: ['s1'], value: 'dup' }, // duplicate per layer+token — trap (g)
                ],
              },
            ],
          },
          {
            id: 'ml',
            config: nativeRole('morpheme'),
            tokens: [
              {
                id: 'm1',
                begin: 0,
                end: 6,
                precedence: 1,
                metadata: { form: 'perro', morphType: 'stem' },
              },
              { id: 'm2', begin: 0, end: 6, precedence: 2, metadata: { form: '' } }, // '' is meaningful
              { id: 'm3', begin: 7, end: 13, precedence: 1, metadata: {} }, // no form key at all
              { id: 'mOrphan', begin: 15, end: 18, precedence: 1, metadata: { form: 'or' } }, // matches no word extent
            ],
            spanLayers: [
              {
                id: 'slGloss',
                name: 'Gloss',
                config: { igt: { scope: 'Morpheme' } },
                spans: [{ id: 'sp6', tokens: ['m1'], value: 'dog' }],
              },
            ],
          },
          {
            id: 'al',
            config: nativeRole('time-alignment'),
            tokens: [
              {
                id: 'a1',
                begin: 0,
                end: 14,
                metadata: { timeBegin: 1.25, timeEnd: 3.5, note: 'x' },
              },
            ],
          },
        ],
      },
    ],
  };
}

export const makeNativeProject = () => ({
  id: 'p1',
  name: 'Proj',
  config: {
    igt: {
      initialized: true,
      documentMetadata: [{ name: 'Source' }],
      autoAnalysis: { enabled: false },
    },
  },
  textLayers: makeNativeRaw().textLayers,
});

// Another Plaid app's layers beside this app's, on the loss-trap document. The
// app is made up (namespace `other`), since the archive must carry any app's
// layers without knowing it:
//   - a root token layer (overlap `any`) holding a ZERO-WIDTH token, with a
//     span layer and a relation layer on that
//   - a token layer nested in this app's word layer, and one nested in THAT,
//     listed child first so the archive has to put the parent first itself
//   - a span layer on this app's word layer that no field is, with a relation
//     layer hanging on it
//   - its own settings on the baseline text layer and on the project
// Body: "perros corren. extra". w1 = perros [0,6), w2 = corren [7,13).
export function makeOtherAppRaw() {
  const raw = makeNativeRaw();
  const text = raw.textLayers[0];
  text.config = { ...text.config, other: { locale: 'es' } };
  const wordLayer = text.tokenLayers.find((tl) => tl.id === 'wl');
  wordLayer.overlapMode = 'non-overlapping';
  wordLayer.parentTokenLayer = null;
  wordLayer.spanLayers.push({
    id: 'olLemma',
    name: 'Lemma',
    config: { other: { lemma: true } },
    spans: [
      { id: 'lem1', tokens: ['w1'], value: 'perro' },
      { id: 'lem2', tokens: ['w2'], value: 'correr', metadata: { prov: 'inferred' } },
    ],
    relationLayers: [
      {
        id: 'olDeps',
        name: 'Deps',
        config: { other: { deps: true } },
        relations: [{ id: 'dep1', source: 'lem2', target: 'lem1', value: 'nsubj' }],
      },
    ],
  });
  text.tokenLayers.push(
    {
      id: 'olNodes',
      name: 'Nodes',
      overlapMode: 'any',
      parentTokenLayer: null,
      config: { other: { nodes: true } },
      tokens: [
        { id: 'n1', begin: 20, end: 20, precedence: null, metadata: { abstract: 'person' } },
        { id: 'n2', begin: 0, end: 6, precedence: 2 },
      ],
      spanLayers: [
        {
          id: 'olConcepts',
          name: 'Concepts',
          config: { other: { concepts: true } },
          spans: [
            { id: 'c1', tokens: ['n1'], value: 'person' },
            { id: 'c2', tokens: ['n2'], value: 'dog', metadata: { note: 'x' } },
          ],
          relationLayers: [
            {
              id: 'olRels',
              name: 'Relations',
              config: { other: { relations: true } },
              relations: [
                {
                  id: 'r1',
                  source: 'c1',
                  target: 'c2',
                  value: ':ARG0',
                  metadata: { prov: 'inferred' },
                },
              ],
            },
          ],
        },
      ],
    },
    // Nested in the layer after it, and listed first on purpose.
    {
      id: 'olParts',
      name: 'Parts',
      overlapMode: 'any',
      parentTokenLayer: 'olWords',
      config: { other: { parts: true } },
      tokens: [{ id: 'p1', begin: 0, end: 6, precedence: 1 }],
      spanLayers: [],
    },
    {
      id: 'olWords',
      name: 'Words',
      overlapMode: 'non-overlapping',
      parentTokenLayer: 'wl',
      config: { plaid: { role: 'other-word' }, other: { words: true } },
      tokens: [{ id: 'ow1', begin: 0, end: 6 }],
      spanLayers: [],
    },
  );
  return raw;
}

export const makeOtherAppProject = () => ({
  ...makeNativeProject(),
  config: {
    ...makeNativeProject().config,
    plaid: { review: { 'someone@example.com': true } },
    other: { setting: 'x', nested: { a: [1, 2] } },
  },
  textLayers: makeOtherAppRaw().textLayers,
});

/**
 * A lexicon glossed and defined in two languages, its fields in the order a
 * FLEx import gives them: the second language's gloss and definition BEFORE
 * the meta language's (`en`), and filled sparsely. Its senses hold only the
 * one gloss, only the other, both or neither, and the same for definitions.
 * Exporting the first gloss-role field as the gloss dropped every sense
 * without a second-language gloss (REV-CONV4 F1).
 */
export const makeMultilingualVocab = () => ({
  id: 'vm',
  name: 'Lexicon',
  config: {
    igt: {
      fields: {
        pos: { role: 'pos', lang: 'en' },
        'definition (ru)': { role: 'definition', lang: 'ru' },
        'gloss (ru)': { role: 'gloss', lang: 'ru' },
        morphType: {},
        'Note (en)': { lang: 'en' },
        gloss: { role: 'gloss', lang: 'en' },
        definition: { role: 'definition', lang: 'en' },
      },
    },
  },
  items: [
    { id: 'h1', form: 'a', metadata: { gloss: 'a-en', pos: 'N', morphType: 'stem' } },
    {
      id: 'h1both',
      form: 'a',
      metadata: {
        parent: 'h1',
        senseOrder: 1,
        gloss: 'both-en',
        'gloss (ru)': 'both-ru',
        pos: 'N',
      },
    },
    { id: 'h1en', form: 'a', metadata: { parent: 'h1', senseOrder: 2, gloss: 'only-en' } },
    {
      id: 'h1ru',
      form: 'a',
      metadata: { parent: 'h1', senseOrder: 3, 'gloss (ru)': 'only-ru', pos: 'V' },
    },
    {
      id: 'h1none',
      form: 'a',
      metadata: { parent: 'h1', senseOrder: 4, pos: 'ADJ', 'Note (en)': 'a note' },
    },
    { id: 'h2', form: 'b', metadata: { 'gloss (ru)': 'b-ru' } },
    { id: 'h3', form: 'c', metadata: { 'definition (ru)': 'c-def-ru' } },
    { id: 'h3en', form: 'c', metadata: { parent: 'h3', senseOrder: 1, definition: 'def-en' } },
    {
      id: 'h3both',
      form: 'c',
      metadata: {
        parent: 'h3',
        senseOrder: 2,
        definition: 'both-def-en',
        'definition (ru)': 'both-def-ru',
      },
    },
    {
      id: 'h3ru',
      form: 'c',
      metadata: { parent: 'h3', senseOrder: 3, 'definition (ru)': 'def-ru' },
    },
    { id: 'h3none', form: 'c', metadata: { parent: 'h3', senseOrder: 4 } },
  ],
});

/**
 * Two speakers, who talk at once, with times on some words. Ana's "pa" has
 * none, Ben's "ro" was typed over after its time was set, and the last
 * sentence has no segment, so the time of its "lu" is out of place.
 */
export function makeWordTimesDoc() {
  const body = 'mi pa to.\nso ro\nka ti, ne\nlu';
  const timings = {
    mi: { begin: 1.2, end: 1.5, of: 'mi' },
    to: { begin: 2.1004, end: 2.75, of: 'to', prov: 'inferred', provSource: 'aligner' },
    so: { begin: 2.5, end: 3, of: 'so' },
    ro: { begin: 3, end: 3.4, of: 'roo' },
    ka: { begin: 4, end: 4.4, of: 'ka' },
    ti: { begin: 4.4, end: 4.9, of: 'ti' },
    ne: { begin: 5.25, end: 6, of: 'ne' },
    lu: { begin: 7, end: 7.5, of: 'lu' },
  };
  let at = 0;
  const sortedSentences = body.split('\n').map((line, si) => {
    const begin = at;
    at += line.length + 1;
    const pieces = [...line.matchAll(/[a-z]+|[^a-z]+/g)].map(({ 0: content, index }) => {
      if (!/[a-z]/.test(content)) return { type: 'gap', content, isToken: false };
      return {
        type: 'token',
        id: `w-${content}`,
        begin: begin + index,
        end: begin + index + content.length,
        content,
        metadata: timings[content] ? { timing: timings[content] } : {},
        orthographies: {},
        annotations: { POS: span('N') },
        vocabItem: null,
        morphemes: [],
      };
    });
    const tokens = pieces.filter((p) => p.type === 'token');
    return { ...makeSentence({ begin, end: begin + line.length, tokens, pieces }), id: `s${si}` };
  });
  const [s0, s1, s2] = sortedSentences;
  return {
    document: { id: 'd1', name: 'Times', mediaUrl: null, metadata: {} },
    body,
    sortedSentences,
    alignmentTokens: [
      makeAlignmentToken('a0', s0.begin, s0.end, 1, 3, 'Ana'),
      makeAlignmentToken('a1', s1.begin, s1.end, 2.5, 3.5, 'Ben'),
      makeAlignmentToken('a2', s2.begin, s2.end, 4, 6, 'Ana'),
    ],
  };
}
