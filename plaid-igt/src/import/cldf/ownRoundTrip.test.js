// Our own CLDF export read back by our own importer: what the dataset can
// hold comes back where it was.
import { describe, expect, it } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { readCldfDataset } from './readDataset.js';
import { buildCldfDocuments, customColumnChoices, groupingChoices } from './buildDocuments.js';
import { buildCldfDataset } from '../../export/cldf.js';
import { alignSurfaces } from '../align.js';
import { makeFixtureDoc, makeMultilingualVocab, makeSentence } from '../../export/testFixtures.js';

const OPTIONS = {
  glossField: 'Gloss',
  glossScope: 'morpheme',
  translationField: 'Translation',
  commentField: 'Note',
  extras: { sentence: [], word: [], morpheme: [], orthographies: [] },
  speakers: false,
  dictionary: false,
};

const exportThenRead = (documents, options = OPTIONS, vocabularies = []) => {
  const { files } = buildCldfDataset({
    project: { name: 'Fieldwork' },
    languages: {
      object: { name: 'Spanish', glottocode: 'stan1288', iso639P3: 'spa' },
      meta: { name: 'English', iso639P3: 'eng', tag: 'en' },
    },
    documents: documents.map((igtDoc) => ({ igtDoc })),
    vocabularies,
    options,
  });
  const dataset = readCldfDataset(
    zipSync(Object.fromEntries(files.map((f) => [f.path, strToU8(f.data)]))),
  );
  return { dataset, build: buildCldfDocuments(dataset) };
};

describe('document metadata', () => {
  it('keeps a field whose name has a space, an accent or a slash', () => {
    const names = ['Date', 'Título', 'Source/Ref', 'Genre (en)', 'naïve', 'Recording date'];
    const doc = makeFixtureDoc();
    doc.document.metadata = Object.fromEntries(names.map((n) => [n, `value of ${n}`]));
    const { build } = exportThenRead([doc]);
    expect(build.documents[0].metadata).toEqual(doc.document.metadata);
  });
});

describe('words that share a whitespace run', () => {
  // "medio-día": the tokenizer made two words of one run, and "medio" is
  // segmented as an underlying form that does not occur in the text.
  const body = 'el medio-día llega';
  const word = (id, begin, content, morphs) => ({
    id,
    begin,
    end: begin + content.length,
    content,
    metadata: {},
    annotations: {},
    orthographies: {},
    morphemes: morphs.map(([form, gloss], i) => ({
      id: `${id}m${i}`,
      begin,
      end: begin + content.length,
      content: form,
      metadata: { form },
      annotations: { Gloss: { value: gloss } },
    })),
  });
  const tokens = [
    word('w1', 0, 'el', [['el', 'the']]),
    word('w2', 3, 'medio', [
      ['mid', 'half'],
      ['o', 'M'],
    ]),
    word('w3', 9, 'día', [['día', 'day']]),
    word('w4', 13, 'llega', [['llega', 'arrives']]),
  ];
  const doc = () => ({
    document: { id: 'd1', name: 'Mediodía', mediaUrl: null, metadata: {} },
    body,
    sortedSentences: [
      makeSentence({
        begin: 0,
        end: body.length,
        tokens,
        pieces: [
          { type: 'token', ...tokens[0] },
          { type: 'gap', content: ' ' },
          { type: 'token', ...tokens[1] },
          { type: 'gap', content: '-' },
          { type: 'token', ...tokens[2] },
          { type: 'gap', content: ' ' },
          { type: 'token', ...tokens[3] },
        ],
      }),
    ],
    alignmentTokens: [],
  });

  it('come back as the same words with their own analyses', () => {
    const { build } = exportThenRead([doc()]);
    const [d] = build.documents;
    expect(d.body).toBe(body);
    expect(d.words.map((w) => d.body.slice(w.begin, w.end))).toEqual([
      'el',
      'medio',
      'día',
      'llega',
    ]);
    expect(d.words.map((w) => w.morphemes.map((m) => m.fields.Gloss))).toEqual([
      ['the'],
      ['half', 'M'],
      ['day'],
      ['arrives'],
    ]);
    expect(build.warnings.join('\n')).not.toMatch(/aligned by position/);
  });

  it('offer no field or grouping for the column that places them', () => {
    const { dataset } = exportThenRead([doc()]);
    expect(customColumnChoices(dataset).map((c) => c.name)).not.toContain('Surface_Word');
    expect(groupingChoices(dataset).map((c) => c.value)).not.toContain('Surface_Word');
  });

  it('are not written when Primary_Text comes from an orthography', () => {
    const d = doc();
    d.sortedSentences[0].tokens.forEach((t) => (t.orthographies = { Translit: t.content }));
    const { dataset } = exportThenRead([d], { ...OPTIONS, primaryText: 'Translit' });
    const columns = dataset.components.ExampleTable.columns.map((c) => c.name);
    expect(columns).not.toContain('Surface_Word');
  });
});

describe('an unanalyzed word that holds a joint', () => {
  // "nak-kinkin" and "o-" are words nobody segmented. Analyzed_Word gives each
  // as itself, and read as joints that made two morphemes, one of them empty.
  const body = 'nak-kinkin o- (tik-in) uno-dos';
  const plain = (id, begin, content, morphemes = []) => ({
    id,
    begin,
    end: begin + content.length,
    content,
    metadata: {},
    annotations: {},
    orthographies: {},
    morphemes,
  });
  const glossed = (id, begin, content) =>
    plain(id, begin, content, [
      {
        id: `${id}a`,
        content: 'uno',
        metadata: { form: 'uno' },
        annotations: { Gloss: { value: 'one' } },
      },
      {
        id: `${id}b`,
        content: 'dos',
        metadata: { form: 'dos' },
        annotations: { Gloss: { value: 'two' } },
      },
    ]);
  const tokens = [
    plain('w1', 0, 'nak-kinkin'),
    plain('w2', 11, 'o-'),
    plain('w3', 15, '(tik-in)'),
    glossed('w4', 24, 'uno-dos'),
  ];
  const doc = {
    document: { id: 'd1', name: 'Joints', mediaUrl: null, metadata: {} },
    body,
    sortedSentences: [makeSentence({ begin: 0, end: body.length, tokens })],
    alignmentTokens: [],
  };

  it('comes back unanalyzed, and an analysis with values comes back', () => {
    const { build } = exportThenRead([doc]);
    const [d] = build.documents;
    expect(d.words.map((w) => d.body.slice(w.begin, w.end))).toEqual([
      'nak-kinkin',
      'o-',
      '(tik-in)',
      'uno-dos',
    ]);
    expect(d.words.map((w) => w.morphemes.map((m) => m.form))).toEqual([
      [],
      [],
      [],
      ['uno', 'dos'],
    ]);
  });
});

describe('alignSurfaces', () => {
  it('matches a space in a surface against the line break the word spans', () => {
    const body = 'ab 1\n23 uno';
    expect(alignSurfaces(body, 0, body.length, ['ab', '1 23', 'uno']).spans).toEqual([
      { beginU16: 0, endU16: 2 },
      { beginU16: 3, endU16: 7 },
      { beginU16: 8, endU16: 11 },
    ]);
  });

  it('gives up when a word is not there in order, so the caller aligns by position', () => {
    expect(alignSurfaces('uno dos', 0, 7, ['dos', 'uno'])).toBeNull();
    expect(alignSurfaces('uno dos', 0, 3, ['uno', 'dos'])).toBeNull();
  });
});

// A tone mark that is a word of its own right after "ka" keeps "ka" and the
// mark apart in the stored text (Luke, 2026-10-09). Every cell is read
// composed, so the line is read decomposed to find the words, and the body is
// composed with the words' edges: only that character stays decomposed, and
// the text is created with those edges, as the server keeps it.
describe('a word that begins inside a character', () => {
  const body = 'ka\u0301 ma caf\u00e9';
  const word = (id, begin, content, gloss) => ({
    id,
    begin,
    end: begin + [...content].length,
    content,
    metadata: {},
    annotations: {},
    orthographies: {},
    morphemes: [
      {
        id: `${id}m`,
        begin,
        end: begin + [...content].length,
        content,
        metadata: { form: content },
        annotations: { Gloss: { value: gloss } },
      },
    ],
  });
  const tokens = [
    word('w1', 0, 'ka', 'go'),
    word('w2', 2, '\u0301', 'H'),
    word('w3', 4, 'ma', 'there'),
    word('w4', 7, 'caf\u00e9', 'coffee'),
  ];
  const doc = () => ({
    document: { id: 'd1', name: 'Tone', mediaUrl: null, metadata: {} },
    body,
    sortedSentences: [
      makeSentence({
        begin: 0,
        end: [...body].length,
        tokens,
        pieces: [
          { type: 'token', ...tokens[0] },
          { type: 'token', ...tokens[1] },
          { type: 'gap', content: ' ' },
          { type: 'token', ...tokens[2] },
          { type: 'gap', content: ' ' },
          { type: 'token', ...tokens[3] },
        ],
      }),
    ],
    alignmentTokens: [],
  });

  it('comes back with the mark a word of its own on its own letter', () => {
    const { build } = exportThenRead([doc()]);
    const [d] = build.documents;
    expect(d.body).toBe(body);
    const chars = [...d.body];
    expect(d.words.map((w) => chars.slice(w.begin, w.end).join(''))).toEqual([
      'ka',
      '\u0301',
      'ma',
      'caf\u00e9',
    ]);
    expect(d.words.every((w) => w.end > w.begin)).toBe(true);
    // an unsegmented word's gloss is the word's
    expect(d.words.map((w) => w.fields.Gloss)).toEqual(['go', 'H', 'there', 'coffee']);
    expect(d.tokenEdges).toContain(2);
    expect(build.warnings.join('\n')).not.toMatch(/aligned by position/);
  });

  it('reads a line with no such word composed, as before', () => {
    const plain = doc();
    plain.body = 'k\u00e1 ma caf\u00e9';
    plain.sortedSentences[0].end = [...plain.body].length;
    const t = (id, begin, content, gloss) => ({
      type: 'token',
      ...word(id, begin, content, gloss),
    });
    const words = [
      t('w1', 0, 'k\u00e1', 'go'),
      t('w3', 3, 'ma', 'there'),
      t('w4', 6, 'caf\u00e9', 'coffee'),
    ];
    plain.sortedSentences[0].tokens = words;
    plain.sortedSentences[0].pieces = [
      words[0],
      { type: 'gap', content: ' ' },
      words[1],
      { type: 'gap', content: ' ' },
      words[2],
    ];
    const [d] = exportThenRead([plain]).build.documents;
    expect(d.body).toBe('k\u00e1 ma caf\u00e9');
    expect(d.tokenEdges).toBeNull();
  });
});

// LP2-16: a field whose name CSVW cannot hold goes out percent-encoded, with
// the name a person reads in `titles`, and the import lists it by that title.
describe('custom columns, as the review lists them', () => {
  it('are labelled by their titles, not their encoded names', () => {
    const doc = makeFixtureDoc();
    doc.sortedSentences[0].annotations['Translation (pmy)'] = { value: 'Free.' };
    const { dataset } = exportThenRead([doc], {
      ...OPTIONS,
      extras: { ...OPTIONS.extras, sentence: ['Translation (pmy)'] },
    });
    const choice = customColumnChoices(dataset).find(
      (c) => c.name === 'Sentence_Translation%20(pmy)',
    );
    expect(choice).toBeDefined();
    expect(choice.label).toBe('Sentence_Translation (pmy)');
  });
});

// REV-CONV4 F1: a lexicon glossed in two languages, the second language's
// fields first. Every headword and sense comes back holding every value it
// had, each under its own field's name.
describe('a lexicon glossed and defined in two languages', () => {
  const vocab = makeMultilingualVocab();
  const { build } = exportThenRead([makeFixtureDoc()], { ...OPTIONS, dictionary: true }, [vocab]);
  const fieldsOf = (metadata) =>
    Object.fromEntries(
      Object.entries(metadata).filter(([k]) => !['parent', 'senseOrder'].includes(k)),
    );
  const source = (id) => vocab.items.find((it) => it.id === id);

  it('comes back with every headword and, under it, every sense in order', () => {
    expect(build.lexicon.map((e) => [e.form, e.senses.length])).toEqual([
      ['a', 4],
      ['b', 0],
      ['c', 4],
    ]);
  });

  it('gives each headword and sense exactly the values it had', () => {
    const [a, b, c] = build.lexicon;
    expect(a.metadata).toEqual(fieldsOf(source('h1').metadata));
    expect(b.metadata).toEqual(fieldsOf(source('h2').metadata));
    expect(c.metadata).toEqual(fieldsOf(source('h3').metadata));
    const ids = ['h1both', 'h1en', 'h1ru', 'h1none', 'h3en', 'h3both', 'h3ru', 'h3none'];
    expect([...a.senses, ...c.senses].map((sn) => sn.metadata)).toEqual(
      ids.map((id) => fieldsOf(source(id).metadata)),
    );
    expect(build.lexicon.every((e) => e.ownSenses)).toBe(true);
  });
});
