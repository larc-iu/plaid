import { describe, it, expect } from 'vitest';
import { IgtDocument } from '../domain/IgtDocument.js';
import {
  makeNativeRaw as buildRaw,
  makeNativeProject as buildProject,
  makeOtherAppRaw,
  makeOtherAppProject,
} from './testFixtures.js';
import {
  buildProjectFile,
  serializeVocabularyNative,
  serializeDocumentNative,
  NATIVE_FORMAT_VERSION,
} from './nativeJson.js';
import { english } from '../../../plaid-convert/test/english.js';

const makeDoc = (raw = buildRaw()) =>
  new IgtDocument({ raw, project: buildProject(), vocabularies: {} });

describe('serializeDocumentNative', () => {
  const out = serializeDocumentNative(makeDoc(), { mediaFile: 'media/Doc One.wav' });

  it('serializes identity, baseline, and raw metadata wholesale', () => {
    expect(out.id).toBe('doc1');
    expect(out.version).toBe(7);
    expect(out.mediaFile).toBe('media/Doc One.wav');
    // Everything but an import's marks, which are bookkeeping of the run that
    // made the document (see the archive bookkeeping tests).
    expect(out.metadata).toEqual({ Source: 'notes', custom: { k: 1 } });
    expect(out.baseline).toEqual({
      textId: 'text1',
      body: 'perros corren. extra',
      metadata: { lang: 'es' },
    });
  });

  it('builds the sentence tree with field entries carrying span ids and provenance', () => {
    expect(out.sentences).toHaveLength(1);
    const s = out.sentences[0];
    expect(s).toMatchObject({ id: 's1', begin: 0, end: 14, metadata: { speaker: 'A' } });
    expect(s.fields.Translation).toMatchObject({ id: 'sp4', value: 'The dogs run.' });
    const w1 = s.words[0];
    expect(w1.fields.POS).toMatchObject({
      id: 'sp1',
      value: 'NOUN',
      metadata: { prov: 'inferred', provConfirmed: true },
    });
  });

  it('lifts configured orthographies out of token metadata, keeps the rest', () => {
    const w1 = out.sentences[0].words[0];
    expect(w1.orthographies).toEqual({ Translit: 'pt' });
    expect(w1.metadata).toEqual({ 'orthog:Other': 'u', custom: 'x' });
    expect(out.sentences[0].words[1].orthographies).toEqual({}); // no key → unset, not ''
  });

  it('keeps the time of a word as stored, its own mark inside it', () => {
    const raw = buildRaw();
    const layer = raw.textLayers[0].tokenLayers.find((l) => l.id === 'wl');
    const timing = { begin: 0.5, end: 1, of: 'pero', prov: 'inferred', provSource: 'service:x' };
    layer.tokens.find((w) => w.id === 'w1').metadata.timing = timing;
    const [w1] = serializeDocumentNative(makeDoc(raw)).sentences[0].words;
    expect(w1.metadata).toEqual({ 'orthog:Other': 'u', custom: 'x', timing });
  });

  it('represents a multi-token span as repeated entries sharing one span id', () => {
    const [w1, w2] = out.sentences[0].words;
    expect(w1.fields.Phrase.id).toBe('sp2');
    expect(w2.fields.Phrase.id).toBe('sp2');
  });

  it('emits morphemes with precedence and the form present-vs-absent distinction', () => {
    const morphemes = out.sentences[0].words[0].morphemes;
    expect(morphemes.map((m) => m.precedence)).toEqual([1, 2]);
    expect(morphemes[0]).toMatchObject({ id: 'm1', form: 'perro', morphType: 'stem' });
    expect(morphemes[0].fields.Gloss).toMatchObject({ id: 'sp6', value: 'dog' });
    expect(morphemes[1].form).toBe(''); // present but empty
    const m3 = out.sentences[0].words[1].morphemes[0];
    expect('form' in m3).toBe(false); // key absent entirely
    expect('morphType' in m3).toBe(false);
  });

  it('carries the gaps of a morpheme in several pieces', () => {
    const raw = buildRaw();
    const layer = raw.textLayers[0].tokenLayers.find((l) => l.id === 'ml');
    layer.tokens[0].metadata = { form: 'pe_o', pieceGaps: [1] };
    const [m] = serializeDocumentNative(makeDoc(raw)).sentences[0].words[0].morphemes;
    expect(m).toMatchObject({ form: 'pe_o', metadata: { pieceGaps: [1] } });
  });

  it('writes no morpheme for a word that has none stored', async () => {
    // The archive records what is STORED. A word nobody has segmented shows a
    // morpheme that derive synthesizes (domain/virtualMorpheme.js): serializing
    // it would put a `virtual:` id into a format whose ids are correlation keys,
    // and re-importing would turn it into a row the source never had.
    const { buildRawDoc } = await import('../domain/test-helpers.js');
    const bare = serializeDocumentNative(
      new IgtDocument({
        raw: buildRawDoc({ morphemes: [] }),
        project: { id: 'proj-1', vocabs: [], config: {} },
        vocabularies: {},
      }),
      {},
    );
    const words = bare.sentences[0].words;
    expect(words.length).toBeGreaterThan(0);
    for (const w of words) expect(w.morphemes).toEqual([]);
    expect(JSON.stringify(bare)).not.toContain('virtual:');
  });

  it('inlines the LAST single-token vocab link (what the editor shows); rest go to extras', () => {
    const m1 = out.sentences[0].words[0].morphemes[0];
    expect(m1.vocab).toMatchObject({ linkId: 'l2', vocabId: 'vocab1', itemId: 'item2' });
    expect(out.extraVocabLinks).toMatchObject([
      {
        id: 'l1',
        vocabId: 'vocab1',
        itemId: 'item1',
        tokens: ['m1'],
        metadata: { prov: 'inferred', provSource: 'flex-import' },
      },
      {
        id: 'l3',
        vocabId: 'vocab1',
        itemId: 'item3',
        tokens: ['w1', 'w2'],
        metadata: { note: 'multi' },
      },
    ]);
    // Each carries where the server listed it, so an import can put them back
    // in that order and show what this project showed.
    expect(out.extraVocabLinks.map((l) => typeof l.order)).toEqual(['number', 'number']);
  });

  it('archives links on tokens outside the tree instead of dropping them', () => {
    const raw = buildRaw();
    raw.textLayers[0].tokenLayers[0].vocabs[0].vocabLinks.push(
      { id: 'lOrphan', tokens: ['w3'], vocabItem: { id: 'item1' }, metadata: { prov: 'inferred' } }, // orphan word
      { id: 'lSent', tokens: ['s1'], vocabItem: { id: 'item1' } }, // sentence token
    );
    const o = serializeDocumentNative(makeDoc(raw));
    const ids = o.extraVocabLinks.map((l) => l.id);
    expect(ids).toContain('lOrphan');
    expect(ids).toContain('lSent');
    expect(o.extraVocabLinks.find((l) => l.id === 'lOrphan').metadata).toEqual({
      prov: 'inferred',
    });
  });

  it('catches orphan tokens and surplus/unscoped spans in the completeness sweep', () => {
    expect(out.orphanTokens).toEqual([
      { layer: 'word', id: 'w3', begin: 15, end: 20, metadata: { stray: true } },
      {
        layer: 'morpheme',
        id: 'mOrphan',
        begin: 15,
        end: 18,
        precedence: 1,
        metadata: { form: 'or' },
      },
    ]);
    expect(out.extraSpans).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'sp3',
          layer: { id: 'slMystery', name: 'Mystery', scope: null },
          tokens: ['w1'],
          value: '?',
        }),
        expect.objectContaining({
          id: 'sp5',
          layer: { id: 'slTr', name: 'Translation', scope: 'Sentence' },
          tokens: ['s1'],
          value: 'dup',
        }),
      ]),
    );
    expect(out.extraSpans).toHaveLength(2);
  });

  it('records a tree span whose membership reaches an orphan token in extraSpans too', () => {
    const raw = buildRaw();
    raw.textLayers[0].tokenLayers[0].spanLayers[0].spans.push({
      id: 'spMixed',
      tokens: ['w1', 'w3'],
      value: 'mixed',
    }); // w3 is outside the sentence
    const o = serializeDocumentNative(makeDoc(raw));
    // Reachable from w1's fields… but the full membership lives in extraSpans.
    const mixed = o.extraSpans.find((s) => s.id === 'spMixed');
    expect(mixed.tokens).toEqual(['w1', 'w3']);
  });

  it('sweeps span layers on the time-alignment layer', () => {
    const raw = buildRaw();
    raw.textLayers[0].tokenLayers[3].spanLayers = [
      {
        id: 'slAl',
        name: 'AlignNote',
        config: {},
        spans: [{ id: 'spAl', tokens: ['a1'], value: 'noisy' }],
      },
    ];
    const o = serializeDocumentNative(makeDoc(raw));
    expect(o.extraSpans.find((s) => s.id === 'spAl')).toMatchObject({
      id: 'spAl',
      layer: { id: 'slAl', name: 'AlignNote', scope: null },
      tokens: ['a1'],
      value: 'noisy',
    });
  });

  it('lifts alignment times (seconds) and keeps residual metadata', () => {
    expect(out.alignment).toEqual([
      { id: 'a1', begin: 0, end: 14, timeBegin: 1.25, timeEnd: 3.5, metadata: { note: 'x' } },
    ]);
  });

  it('degrades to empty structures on a bare document', () => {
    const bare = serializeDocumentNative(makeDoc({ id: 'd', textLayers: [] }));
    expect(bare).toMatchObject({
      id: 'd',
      mediaFile: null,
      metadata: {},
      sentences: [],
      alignment: [],
      extraVocabLinks: [],
      extraSpans: [],
      orphanTokens: [],
    });
    expect(bare.baseline.body).toBe('');
  });
});

describe('serializeDocumentNative — comments', () => {
  const comment = (over = {}) => ({
    id: 'c1',
    entityType: 'token',
    entityId: 'w1',
    author: { id: 'ada@x.com', name: 'Ada Lovelace' },
    body: 'Dative?',
    createdAt: '2026-08-14T09:31:07Z',
    updatedAt: '2026-08-14T09:31:07Z',
    ...over,
  });

  it('omits the key entirely when a document has no comments', () => {
    expect(serializeDocumentNative(makeDoc())).not.toHaveProperty('comments');
    expect(serializeDocumentNative(makeDoc(), { comments: [] })).not.toHaveProperty('comments');
  });

  it('records the anchor, the author identity, and both timestamps', () => {
    const { comments } = serializeDocumentNative(makeDoc(), { comments: [comment()] });
    expect(comments).toEqual([
      {
        id: 'c1',
        anchor: { type: 'token', id: 'w1' },
        anchorLabel: null,
        author: { id: 'ada@x.com', name: 'Ada Lovelace' },
        body: 'Dative?',
        createdAt: '2026-08-14T09:31:07Z',
        updatedAt: '2026-08-14T09:31:07Z',
      },
    ]);
  });

  it('carries every anchor type the archive can represent', () => {
    const anchors = [
      ['document', 'doc1'],
      ['text', 'text1'],
      ['token', 'w1'],
      ['span', 'sp1'],
    ];
    const { comments } = serializeDocumentNative(makeDoc(), {
      comments: anchors.map(([t, id], i) => comment({ id: `c${i}`, entityType: t, entityId: id })),
    });
    expect(comments.map((c) => [c.anchor.type, c.anchor.id])).toEqual(anchors);
  });

  it('keeps a comment on what only the completeness sweep carries', () => {
    // w3 sits outside every sentence (an orphan token), sp5 is the duplicate
    // the tree skips (an extra span), a1 is an alignment token.
    const { comments } = serializeDocumentNative(makeDoc(), {
      comments: [
        comment({ id: 'c1', entityId: 'w3' }),
        comment({ id: 'c2', entityId: 'mOrphan' }),
        comment({ id: 'c3', entityType: 'span', entityId: 'sp5' }),
        comment({ id: 'c4', entityId: 'a1' }),
      ],
    });
    expect(comments.map((c) => c.id)).toEqual(['c1', 'c2', 'c3', 'c4']);
  });

  it('drops a comment whose anchor is not in the file, and says how many', () => {
    // A comment outlives its anchor on the server, so it can be about a token,
    // an annotation or a relation that is gone. None has a node here for a
    // re-importer to hang the comment on.
    const warnings = [];
    const { comments } = serializeDocumentNative(makeDoc(), {
      comments: [
        comment(),
        comment({ id: 'c2', entityType: 'relation', entityId: 'r1' }),
        comment({ id: 'c3', entityId: 'deleted-token' }),
        comment({ id: 'c4', entityType: 'span', entityId: 'deleted-span' }),
        comment({ id: 'c5', entityType: 'document', entityId: 'other-doc' }),
        comment({ id: 'c6', entityType: 'text', entityId: 'other-text' }),
        comment({ id: 'c7', entityType: 'vocab-item', entityId: 'item1' }),
      ],
      onWarning: (msg) => warnings.push(msg),
    });
    expect(comments.map((c) => c.id)).toEqual(['c1']);
    expect(english(warnings)).toEqual([
      '6 comments not exported (their subject is deleted, or belongs to another app)',
    ]);
  });

  it('counts one dropped comment in the singular', () => {
    const warnings = [];
    serializeDocumentNative(makeDoc(), {
      comments: [comment({ entityId: 'deleted-token' })],
      onWarning: (msg) => warnings.push(msg),
    });
    expect(english(warnings)).toEqual([
      '1 comment not exported (their subject is deleted, or belongs to another app)',
    ]);
  });

  it('keeps a missing display name as null rather than inventing one', () => {
    const { comments } = serializeDocumentNative(makeDoc(), {
      comments: [comment({ author: { id: 'ada@x.com', name: null } })],
    });
    expect(comments[0].author).toEqual({ id: 'ada@x.com', name: null });
  });
});

describe('serializeVocabularyNative', () => {
  // Item order is the server's, which IS creation order. It must NOT be
  // re-sorted by id: within one bulk write every id shares a UUIDv7
  // millisecond and the rest is random, so an id sort shuffles the batch.
  it('keeps the given item order and the field list as stored', () => {
    const out = serializeVocabularyNative({
      id: 'v1',
      name: 'Lex',
      config: { igt: { fields: { gloss: { inline: true }, custom: { inline: false } } } },
      items: [
        { id: 'b', form: 'zeta', metadata: { gloss: 'z' } },
        { id: 'a', form: 'alpha', metadata: {} },
      ],
    });
    // In the stored order, and no built-in field the list leaves out.
    expect(out.fields).toEqual([
      { name: 'gloss', inline: true, role: null },
      { name: 'custom', inline: false, role: null },
    ]);
    expect(out.items).toEqual([
      { id: 'b', form: 'zeta', metadata: { gloss: 'z' } },
      { id: 'a', form: 'alpha' }, // empty metadata omitted
    ]);
    expect(out.tagsets).toBeNull(); // none configured
  });

  it("carries the vocabulary's own tagsets and each field's tagset / lang", () => {
    const tagsets = { POS: { delimiters: '', mode: 'closed', values: [{ value: 'n' }] } };
    const out = serializeVocabularyNative({
      id: 'v1',
      name: 'Lex',
      config: {
        igt: {
          fields: { pos: { inline: true, tagset: 'POS' }, Plural: { inline: false, lang: 'ru' } },
          tagsets,
        },
      },
      items: [],
    });
    expect(out.fields).toEqual([
      { name: 'pos', inline: true, tagset: 'POS', role: null },
      { name: 'Plural', inline: false, lang: 'ru', role: null },
    ]);
    expect(out.tagsets).toEqual(tagsets);
  });

  it('writes a stored scope of sense, and no list for a vocabulary that stores none', () => {
    const out = serializeVocabularyNative({
      id: 'v1',
      name: 'Lex',
      config: { igt: { fields: { Source: { inline: false, scope: 'sense' } } } },
      items: [],
    });
    expect(out.fields).toEqual([{ name: 'Source', inline: false, scope: 'sense', role: null }]);
    expect(serializeVocabularyNative({ id: 'v2', name: 'Bare', items: [] }).fields).toBeNull();
  });
});

describe('serializeVocabularyNative — comments', () => {
  const vocab = {
    id: 'v1',
    name: 'Lex',
    config: { igt: { fields: { gloss: { inline: true } } } },
    items: [{ id: 'i1', form: 'perro', metadata: { gloss: 'dog' } }],
  };
  const comment = (over = {}) => ({
    id: 'c1',
    entityType: 'vocab-item',
    entityId: 'i1',
    anchorLabel: 'perro · dog',
    author: { id: 'ada@x.com', name: 'Ada Lovelace' },
    body: 'Also a verb?',
    createdAt: '2026-08-14T09:31:07Z',
    updatedAt: '2026-08-14T09:31:07Z',
    ...over,
  });

  it('omits the key entirely when the vocabulary has no comments', () => {
    expect(serializeVocabularyNative(vocab)).not.toHaveProperty('comments');
    expect(serializeVocabularyNative(vocab, { comments: [] })).not.toHaveProperty('comments');
  });

  it('records an entry comment the way a document file records its own', () => {
    const { comments } = serializeVocabularyNative(vocab, { comments: [comment()] });
    expect(comments).toEqual([
      {
        id: 'c1',
        anchor: { type: 'vocab-item', id: 'i1' },
        anchorLabel: 'perro · dog',
        author: { id: 'ada@x.com', name: 'Ada Lovelace' },
        body: 'Also a verb?',
        createdAt: '2026-08-14T09:31:07Z',
        updatedAt: '2026-08-14T09:31:07Z',
      },
    ]);
  });

  it('drops a comment on a deleted entry, and says how many', () => {
    const warnings = [];
    const { comments } = serializeVocabularyNative(vocab, {
      comments: [comment(), comment({ id: 'c2', entityId: 'gone' })],
      onWarning: (msg) => warnings.push(msg),
    });
    expect(comments.map((c) => c.id)).toEqual(['c1']);
    expect(english(warnings)).toEqual(['1 comment on deleted entries not exported']);
  });
});

describe('buildProjectFile', () => {
  it('emits version, schema, layer map, and the manifest', () => {
    const out = buildProjectFile({
      project: buildProject(),
      documents: [{ id: 'doc1', name: 'Doc One', file: 'documents/Doc One.json', mediaFile: null }],
      vocabularies: [{ id: 'vocab1', name: 'Lex', file: 'vocabularies/Lex.json' }],
      asOf: null,
      exportedAt: '2026-06-12T00:00:00.000Z',
    });
    expect(out.format).toBe('plaid-igt');
    expect(out.formatVersion).toBe(NATIVE_FORMAT_VERSION);
    expect(out.project).toEqual({ id: 'p1', name: 'Proj', igt: true });
    // A project only another app set up says so.
    const noIgt = buildProjectFile({
      project: { id: 'p2', name: 'Other', config: { ud: { language: 'es' } }, textLayers: [] },
      documents: [],
      vocabularies: [],
      exportedAt: 'x',
    });
    expect(noIgt.project).toEqual({ id: 'p2', name: 'Other', igt: false });
    // Nor does one holding igt keys that igt never finished setting up: an
    // export preset written by a script, or a setup that failed partway
    // (REV-RT 2). The import's end reads the same flag.
    const unfinished = buildProjectFile({
      project: {
        id: 'p3',
        name: 'Unfinished',
        config: { igt: { export: { format: 'cldf' } } },
        textLayers: [],
      },
      documents: [],
      vocabularies: [],
      exportedAt: 'x',
    });
    expect(unfinished.project).toEqual({ id: 'p3', name: 'Unfinished', igt: false });
    expect(out.schema).toEqual({
      orthographies: [{ name: 'Translit' }],
      fields: {
        sentence: [{ name: 'Translation', lexiconField: null, sentenceRole: null }],
        word: [
          { name: 'POS', lexiconField: null },
          { name: 'Phrase', lexiconField: null },
        ],
        morpheme: [{ name: 'Gloss', lexiconField: null }],
      },
      ignoredTokens: null,
      documentMetadata: [{ name: 'Source' }],
      autoAnalysis: { enabled: false },
      tagsets: null,
      languages: null,
      speakers: null,
      serviceDefaults: null,
      compose: null,
      exportPresets: null,
      sentenceLinks: null,
    });
    expect(out.layers).toMatchObject({
      baselineText: 'tl1',
      sentence: 'sl',
      word: 'wl',
      morpheme: 'ml',
      timeAlignment: 'al',
    });
    expect(out.layers.spanLayers).toEqual(
      expect.arrayContaining([
        { id: 'slMystery', name: 'Mystery', scope: null },
        { id: 'slGloss', name: 'Gloss', scope: 'Morpheme' },
      ]),
    );
    expect(out.documents).toHaveLength(1);
    expect(out.vocabularies).toHaveLength(1);
    expect(out.guidelines).toEqual([]);
  });

  it("carries the project's annotation manual, which is the one thing it said in prose", () => {
    // Every other thing a project says about itself was already in `schema`.
    // The manual was the piece the lossless archive silently dropped.
    const out = buildProjectFile({
      project: buildProject(),
      documents: [],
      vocabularies: [],
      guidelines: [
        { id: 'g1', title: 'Loanwords', body: 'Not segmented.', pinned: true },
        { id: 'g2', title: 'Later', body: '', pinned: false },
      ],
      exportedAt: 'x',
    });
    expect(out.guidelines).toEqual([
      { title: 'Loanwords', body: 'Not segmented.', pinned: true },
      // An empty one is still a heading somebody made, and comes back as one.
      { title: 'Later', body: '', pinned: false },
    ]);
    // No id: nothing in the archive points at a guideline, and carrying one the
    // importer ignores would say it meant something.
    expect(out.guidelines.every((g) => !('id' in g))).toBe(true);
  });

  it('carries the project config the wizard cannot rebuild', () => {
    // The archive is meant to be lossless. These all used to be dropped, so a
    // round trip quietly returned a project with no tagsets and no languages.
    const project = buildProject();
    Object.assign(project.config.igt, {
      tagsets: { Leipzig: { delimiters: '.', mode: 'closed', values: [{ value: 'PL' }] } },
      languages: { object: { name: 'Lamkang', glottocode: 'lamk1238' }, meta: { name: 'English' } },
      speakers: ['Speaker 1', 'Speaker 2'],
      serviceDefaults: { analyze: { impl: 'polygloss' } },
      export: { presets: [{ name: 'For the paper' }] },
      compose: { codes: [{ code: "b'", char: 'ɓ' }] },
    });
    const out = buildProjectFile({
      project,
      documents: [],
      vocabularies: [],
      exportedAt: 'x',
    });
    expect(out.schema.tagsets).toEqual(project.config.igt.tagsets);
    expect(out.schema.languages).toEqual(project.config.igt.languages);
    expect(out.schema.speakers).toEqual(['Speaker 1', 'Speaker 2']);
    expect(out.schema.serviceDefaults).toEqual({ analyze: { impl: 'polygloss' } });
    expect(out.schema.exportPresets).toEqual({ presets: [{ name: 'For the paper' }] });
    expect(out.schema.compose).toEqual({ codes: [{ code: "b'", char: 'ɓ' }] });
  });

  it('carries the ignored-tokens rule once, in the schema', () => {
    const project = buildProject();
    const rule = { type: 'unicodePunctuation', whitelist: ["'"], blacklist: [] };
    const word = project.textLayers[0].tokenLayers.find((l) => l.id === 'wl');
    word.config = { ...word.config, plaid: { ...word.config?.plaid, ignoredTokens: rule } };
    const out = buildProjectFile({ project, documents: [], vocabularies: [], exportedAt: 'x' });
    expect(out.schema.ignoredTokens).toEqual(rule);
    expect(out.otherLayers.config.word?.plaid?.ignoredTokens).toBeUndefined();
  });

  it("carries each field's tagset reference, on the field", () => {
    // A tagset that arrives without knowing which field it governs is a list
    // that enforces nothing.
    const project = buildProject();
    const gloss = project.textLayers
      .flatMap((tl) => tl.tokenLayers || [])
      .flatMap((tl) => tl.spanLayers || [])
      .find((sl) => sl.name === 'Gloss');
    gloss.config.igt.tagset = 'Leipzig';
    const out = buildProjectFile({ project, documents: [], vocabularies: [], exportedAt: 'x' });
    expect(out.schema.fields.morpheme).toEqual([
      { name: 'Gloss', tagset: 'Leipzig', lexiconField: null },
    ]);
    // A field with no tagset stays a bare name.
    expect(out.schema.fields.sentence).toEqual([
      { name: 'Translation', lexiconField: null, sentenceRole: null },
    ]);
  });

  it("carries each field's recorded language, on the field", () => {
    // A FLEx or ELAN import records the writing system a field's values are
    // in, and the FLEx and LIFT exports tag the field by it. The archive used
    // to drop it, so a project came back mislabelling its glosses.
    const project = buildProject();
    const translation = project.textLayers
      .flatMap((tl) => tl.tokenLayers || [])
      .flatMap((tl) => tl.spanLayers || [])
      .find((sl) => sl.name === 'Translation');
    translation.config.igt.lang = 'pmy';
    const out = buildProjectFile({ project, documents: [], vocabularies: [], exportedAt: 'x' });
    expect(out.schema.fields.sentence).toEqual([
      { name: 'Translation', lang: 'pmy', lexiconField: null, sentenceRole: null },
    ]);
  });

  it("carries a sentence field's role, on the field, null for none", () => {
    const project = buildProject();
    const translation = project.textLayers
      .flatMap((tl) => tl.tokenLayers || [])
      .flatMap((tl) => tl.spanLayers || [])
      .find((sl) => sl.name === 'Translation');
    translation.config.igt.sentenceRole = 'translation';
    const out = buildProjectFile({ project, documents: [], vocabularies: [], exportedAt: 'x' });
    expect(out.schema.fields.sentence).toEqual([
      { name: 'Translation', lexiconField: null, sentenceRole: 'translation' },
    ]);
    // A word or morpheme field has no role to carry.
    expect(out.schema.fields.word.every((f) => !('sentenceRole' in f))).toBe(true);
  });

  it("carries a translation field's confirmed language, on the field, left out for none", () => {
    const project = buildProject();
    const translation = project.textLayers
      .flatMap((tl) => tl.tokenLayers || [])
      .flatMap((tl) => tl.spanLayers || [])
      .find((sl) => sl.name === 'Translation');
    translation.config.igt.language = 'en';
    const out = buildProjectFile({ project, documents: [], vocabularies: [], exportedAt: 'x' });
    expect(out.schema.fields.sentence).toEqual([
      { name: 'Translation', lexiconField: null, sentenceRole: null, language: 'en' },
    ]);
    expect(out.schema.fields.word.every((f) => !('language' in f))).toBe(true);
  });

  it('passes through null autoAnalysis without baking defaults', () => {
    const project = buildProject();
    delete project.config.igt.autoAnalysis;
    const out = buildProjectFile({
      project,
      documents: [],
      vocabularies: [],
      exportedAt: 'x',
    });
    expect(out.schema.autoAnalysis).toBeNull();
  });
});

describe('serializeVocabularyNative, the dictionary side of a field', () => {
  it("carries each field's type, many and scope", () => {
    const out = serializeVocabularyNative({
      id: 'v',
      name: 'L',
      config: {
        igt: {
          fields: {
            gloss: { inline: true, role: 'gloss' },
            variantOf: { inline: false, type: 'item' },
            seeAlso: { inline: false, type: 'item', many: true },
            etymology: { inline: false, scope: 'entry' },
          },
        },
      },
      items: [],
    });
    expect(out.fields.find((f) => f.name === 'variantOf')).toEqual({
      name: 'variantOf',
      inline: false,
      type: 'item',
      role: null,
    });
    expect(out.fields.find((f) => f.name === 'seeAlso')).toMatchObject({
      type: 'item',
      many: true,
    });
    expect(out.fields.find((f) => f.name === 'etymology')).toMatchObject({ scope: 'entry' });
    // A role is always written, null for none.
    expect(out.fields.find((f) => f.name === 'gloss')).toEqual({
      name: 'gloss',
      inline: true,
      role: 'gloss',
    });
  });
});

describe('archive bookkeeping', () => {
  it("leaves this app's import key out of the file, so a round trip is idempotent", () => {
    const vocab = {
      id: 'v1',
      name: 'Lexicon',
      items: [
        {
          id: 'i1',
          form: 'dog',
          metadata: { gloss: 'dog', nativeImportId: 'from-an-older-archive' },
        },
        { id: 'i2', form: 'cat', metadata: { gloss: 'cat' } },
      ],
    };
    const out = serializeVocabularyNative(vocab);
    expect(out.items[0].metadata).toEqual({ gloss: 'dog' });
    expect(out.items[1].metadata).toEqual({ gloss: 'cat' });
    // The entry is still identified, which is what dedup matches on.
    expect(out.items.map((i) => i.id)).toEqual(['i1', 'i2']);
  });
});

describe('the archive records what is stored, exactly', () => {
  it('keeps the whole of an annotation over two words, one of which shows another', () => {
    // The editor shows the first annotation of a field on each word. `spOne`
    // on perros came first, so the two-word `sp2` shows on corren only, and
    // the tree holds it there alone.
    const raw = buildRaw();
    const phrase = raw.textLayers[0].tokenLayers[0].spanLayers[1];
    phrase.spans.unshift({ id: 'spOne', tokens: ['w1'], value: 'N' });
    const o = serializeDocumentNative(makeDoc(raw));
    const [w1, w2] = o.sentences[0].words;
    expect(w1.fields.Phrase.id).toBe('spOne');
    expect(w2.fields.Phrase.id).toBe('sp2');
    expect(o.extraSpans.find((s) => s.id === 'sp2')).toMatchObject({ tokens: ['w1', 'w2'] });
    expect(o.extraSpans.find((s) => s.id === 'spOne')).toBeUndefined();
  });

  it('writes a precedence only where a token has one, on every kind of token', () => {
    const raw = buildRaw();
    const layer = (role) =>
      raw.textLayers[0].tokenLayers.find((tl) => tl.config.plaid.role === role);
    layer('word').tokens[0].precedence = 3;
    layer('sentence').tokens[0].precedence = 2;
    layer('time-alignment').tokens[0].precedence = 5;
    delete layer('morpheme').tokens.find((t) => t.id === 'm3').precedence;
    const o = serializeDocumentNative(makeDoc(raw));
    const [w1, w2] = o.sentences[0].words;
    expect(o.sentences[0].precedence).toBe(2);
    expect(w1.precedence).toBe(3);
    expect('precedence' in w2).toBe(false);
    expect(w1.morphemes.map((m) => m.precedence)).toEqual([1, 2]);
    expect('precedence' in w2.morphemes[0]).toBe(false);
    expect(o.alignment[0].precedence).toBe(5);
  });

  it('leaves out the times of a segment that has none', () => {
    const raw = buildRaw();
    raw.textLayers[0].tokenLayers[3].tokens[0].metadata = { speaker: 'Ada' };
    const o = serializeDocumentNative(makeDoc(raw));
    expect(o.alignment).toEqual([{ id: 'a1', begin: 0, end: 14, metadata: { speaker: 'Ada' } }]);
  });

  it("records what this app's layers are called, and every token layer's place", () => {
    const project = makeOtherAppProject();
    const text = project.textLayers[0];
    text.name = 'Text';
    text.tokenLayers.find((tl) => tl.id === 'wl').name = 'Tokens';
    // Another app's layer between this app's word and sentence layers.
    const nodes = text.tokenLayers.findIndex((tl) => tl.id === 'olNodes');
    text.tokenLayers.splice(1, 0, ...text.tokenLayers.splice(nodes, 1));
    const { layers } = buildProjectFile({ project, documents: [], vocabularies: [] });
    expect(layers.names).toMatchObject({ baselineText: 'Text', word: 'Tokens' });
    expect(layers.tokenLayerOrder.slice(0, 3)).toEqual([
      { role: 'word' },
      { id: 'olNodes' },
      { role: 'sentence' },
    ]);
    expect(layers.tokenLayerOrder).toHaveLength(text.tokenLayers.length);
  });

  it("leaves an import's marks out of the document's metadata", () => {
    const raw = buildRaw();
    raw.metadata = { Source: 'notes', importSource: 'flex-guid', importDone: true };
    expect(serializeDocumentNative(makeDoc(raw)).metadata).toEqual({ Source: 'notes' });
  });
});

describe("other apps' layers", () => {
  // The fixture's app is made up. The archive knows which layers are this
  // app's own, and carries everything else as it is.
  const otherDoc = () =>
    new IgtDocument({ raw: makeOtherAppRaw(), project: makeOtherAppProject(), vocabularies: {} });
  const manifest = () =>
    buildProjectFile({
      project: makeOtherAppProject(),
      documents: [],
      vocabularies: [],
      exportedAt: '2026-09-19T00:00:00.000Z',
    });

  it("carries the project's other settings, but not this app's or the review list", () => {
    expect(manifest().otherConfig).toEqual({ other: { setting: 'x', nested: { a: [1, 2] } } });
  });

  it("carries every layer's rules but this app's, and none where a layer holds none", () => {
    const project = makeOtherAppProject();
    const text = project.textLayers[0];
    const sentence = text.tokenLayers.find((tl) => tl.config?.plaid?.role === 'sentence');
    const words = text.tokenLayers.find((tl) => tl.id === 'olWords');
    const nodes = text.tokenLayers.find((tl) => tl.id === 'olNodes');
    const relations = nodes.spanLayers[0].relationLayers[0];
    const inSentence = [{ type: 'same-ancestor', tokenLayer: sentence.id }];
    sentence.constraints = { igt: [{ type: 'single-link' }], other: [{ type: 'coextensive' }] };
    words.constraints = { other: [{ type: 'coextensive' }], empty: [] };
    relations.constraints = { other: inSentence };
    const { otherLayers } = buildProjectFile({ project, documents: [], vocabularies: [] });
    expect(otherLayers.constraints).toEqual({ sentence: { other: [{ type: 'coextensive' }] } });
    const described = (id) => otherLayers.tokenLayers.find((tl) => tl.id === id);
    expect(described('olWords').constraints).toEqual({ other: [{ type: 'coextensive' }] });
    expect(described('olNodes').spanLayers[0].relationLayers[0].constraints).toEqual({
      other: inSentence,
    });
    expect('constraints' in described('olNodes')).toBe(false);
    expect('constraints' in described('olNodes').spanLayers[0]).toBe(false);
  });

  it("carries what other namespaces this app's own layers hold, by role", () => {
    expect(manifest().otherLayers.config).toEqual({ baseline: { other: { locale: 'es' } } });
  });

  it('describes every other token layer, parents before the layers nested in them', () => {
    const { tokenLayers } = manifest().otherLayers;
    // The project lists Parts before Words, which Parts is nested in.
    expect(tokenLayers.map((tl) => tl.id)).toEqual(['olNodes', 'olWords', 'olParts']);
    expect(tokenLayers[0]).toEqual({
      id: 'olNodes',
      name: 'Nodes',
      overlapMode: 'any',
      parent: null,
      config: { other: { nodes: true } },
      spanLayers: [
        {
          id: 'olConcepts',
          name: 'Concepts',
          config: { other: { concepts: true } },
          relationLayers: [
            { id: 'olRels', name: 'Relations', config: { other: { relations: true } } },
          ],
        },
      ],
    });
    // A parent that is this app's layer is named by role, since the importer
    // makes that layer itself, and one that is another of these by its id.
    expect(tokenLayers[1]).toMatchObject({
      overlapMode: 'non-overlapping',
      parent: { role: 'word' },
      // Config is verbatim, `plaid` included: a role only its own app reads.
      config: { plaid: { role: 'other-word' }, other: { words: true } },
    });
    expect(tokenLayers[2].parent).toEqual({ id: 'olWords' });
  });

  it("describes span layers on this app's token layers that are no field of it", () => {
    const { spanLayers } = manifest().otherLayers;
    expect(spanLayers).toEqual([
      {
        id: 'slMystery',
        tokenLayer: 'word',
        scope: null,
        name: 'Mystery',
        config: {},
        relationLayers: [],
      },
      {
        id: 'olLemma',
        tokenLayer: 'word',
        scope: null,
        name: 'Lemma',
        config: { other: { lemma: true } },
        relationLayers: [{ id: 'olDeps', name: 'Deps', config: { other: { deps: true } } }],
      },
    ]);
  });

  it('describes nothing for a project that is only this app', () => {
    const { otherConfig, otherLayers } = buildProjectFile({
      project: buildProject(),
      documents: [],
      vocabularies: [],
      exportedAt: '2026-09-19T00:00:00.000Z',
    });
    expect(otherConfig).toEqual({});
    expect(otherLayers.config).toEqual({});
    expect(otherLayers.tokenLayers).toEqual([]);
    // The unscoped Mystery layer is still one, as it was before.
    expect(otherLayers.spanLayers.map((sl) => sl.name)).toEqual(['Mystery']);
  });

  it("writes each document's tokens, spans and relations, naming their layers", () => {
    const out = serializeDocumentNative(otherDoc());
    // Parents first, though the project lists Parts before Words.
    expect(out.otherLayers.tokens.map((e) => e.layer)).toEqual(['olNodes', 'olWords', 'olParts']);
    expect(out.otherLayers.tokens[0].tokens).toEqual([
      // Zero-width, as it was.
      { id: 'n1', begin: 20, end: 20, metadata: { abstract: 'person' } },
      { id: 'n2', begin: 0, end: 6, precedence: 2 },
    ]);
    expect(out.otherLayers.spans).toEqual([
      {
        layer: 'olConcepts',
        spans: [
          { id: 'c1', tokens: ['n1'], value: 'person' },
          { id: 'c2', tokens: ['n2'], value: 'dog', metadata: { note: 'x' } },
        ],
      },
    ]);
    // Relations on every relation layer, including one hanging on a span
    // layer of this app's word layer, whose spans are in extraSpans already.
    expect(out.otherLayers.relations).toEqual([
      {
        layer: 'olDeps',
        relations: [{ id: 'dep1', source: 'lem2', target: 'lem1', value: 'nsubj' }],
      },
      {
        layer: 'olRels',
        relations: [
          { id: 'r1', source: 'c1', target: 'c2', value: ':ARG0', metadata: { prov: 'inferred' } },
        ],
      },
    ]);
    expect(out.extraSpans.filter((s) => s.layer.id === 'olLemma').map((s) => s.id)).toEqual([
      'lem1',
      'lem2',
    ]);
    // This app's own tokens are never in there twice.
    expect(JSON.stringify(out.otherLayers)).not.toContain('"w1"');
  });

  it('writes no section for a document with nothing of another app in it', () => {
    expect(serializeDocumentNative(makeDoc())).not.toHaveProperty('otherLayers');
  });

  it("keeps comments on another app's tokens, annotations and relations", () => {
    const warnings = [];
    const comment = (id, entityType, entityId) => ({
      id,
      entityType,
      entityId,
      author: { id: 'ada@x.com', name: null },
      body: 'Hm.',
    });
    const { comments } = serializeDocumentNative(otherDoc(), {
      comments: [
        comment('k1', 'token', 'n1'),
        comment('k2', 'span', 'c2'),
        comment('k3', 'relation', 'r1'),
        comment('k4', 'relation', 'dep1'),
        comment('k5', 'relation', 'gone'),
      ],
      onWarning: (msg) => warnings.push(msg),
    });
    expect(comments.map((c) => c.id)).toEqual(['k1', 'k2', 'k3', 'k4']);
    expect(warnings).toHaveLength(1);
  });
});

describe('buildProjectFile — "Tokenize new text"', () => {
  const build = (project) =>
    buildProjectFile({
      project,
      documents: [],
      vocabularies: [],
      asOf: null,
      exportedAt: '2026-10-04T00:00:00.000Z',
    });

  it('says so when Baseline saves leave new text without words', () => {
    const project = buildProject();
    const words = project.textLayers[0].tokenLayers.find((l) => l.config?.plaid?.role === 'word');
    words.config = { ...words.config, igt: { ...words.config.igt, tokenizeNewText: false } };
    expect(build(project).schema.tokenizeNewText).toBe(false);
  });

  it('says nothing when it is on', () => {
    expect('tokenizeNewText' in build(buildProject()).schema).toBe(false);
  });

  it('says so when the Analyze tab hides morphemes, and nothing when it shows them', () => {
    expect('showMorphemes' in build(buildProject()).schema).toBe(false);
    const project = buildProject();
    const morphs = project.textLayers[0].tokenLayers.find(
      (l) => l.config?.plaid?.role === 'morpheme',
    );
    morphs.config = { ...morphs.config, igt: { ...morphs.config.igt, showInAnalyze: false } };
    expect(build(project).schema.showMorphemes).toBe(false);
  });
});
