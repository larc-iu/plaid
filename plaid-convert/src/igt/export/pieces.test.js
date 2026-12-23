// A morpheme in several pieces (ui/domain/pieces.js) in every written output:
// its pieces where they are said, its gloss under each, hyphens on the side of
// a gap. A "_" with no gap list stays an ordinary form in all of them.
import { describe, expect, it } from 'vitest';
import cases from '../../ui/domain/pieces.conformance.json';
import { formatGb4e, formatPlain, formatTsv, joinMorphemeForms } from '../domain/igtExport.js';
import { joinMorphemeTexts } from '../domain/igtExport.js';
import { buildCldfDataset } from './cldf.js';
import { buildEafDocument } from './elan.js';
import { buildFlextextDocument } from './flextext.js';
import { buildLiftLexicon } from './lift.js';
import { formatExample, latexSelection, defaultLatexOptions } from './latexBook.js';
import { serializeDocumentPlain } from './plainTextDoc.js';
import { buildTextGrid } from './textgrid.js';
import { FLEXTEXT_OPTIONS, makeAlignmentToken, makeSentence } from './testFixtures.js';

const span = (value) => ({ value });
const CIRCUMFIX = {
  id: 'e1',
  form: 'ge_t',
  metadata: { morphType: 'circumfix', gloss: 'PTCP', lexemeForm: 'ge- ... -t' },
};
const morph = ([form, gloss, gaps = null, more = {}]) => ({
  content: form,
  metadata: { form, ...(gaps && { pieceGaps: gaps }), ...more.metadata },
  morphType: more.type ?? null,
  annotations: gloss ? { Gloss: span(gloss) } : {},
  vocabItem: more.entry ?? null,
});
const GESAGT = [
  ['ge_t', 'PTCP', [1], { type: 'circumfix', entry: CIRCUMFIX }],
  ['sag', 'say'],
];
const KATAB = [
  ['k_t_b', 'write', [1, 1]],
  ['a_a', 'PFV', [1]],
];
const word = (content, morphemes) => ({
  content,
  annotations: {},
  orthographies: {},
  metadata: {},
  morphemes: morphemes.map(morph),
});
const docOf = (...words) => {
  let begin = 0;
  const tokens = words.map(([content, morphemes], i) => {
    const w = { id: `w${i}`, begin, end: begin + content.length, ...word(content, morphemes) };
    begin = w.end + 1;
    w.morphemes = w.morphemes.map((m, k) => ({
      id: `m${i}-${k}`,
      begin: w.begin,
      end: w.end,
      ...m,
    }));
    return w;
  });
  const body = words.map(([content]) => content).join(' ');
  return {
    document: { id: 'd1', name: 'Doc', mediaUrl: null, metadata: {} },
    body,
    sortedSentences: [makeSentence({ begin: 0, end: body.length, tokens })],
    alignmentTokens: [makeAlignmentToken('a1', 0, body.length, 0, 2)],
  };
};
const DOC = docOf(['gesagt', GESAGT], ['katab', KATAB]);
const PLAIN = docOf([
  'ge_tsag',
  [
    ['ge_t', 'PTCP'],
    ['sag', 'say'],
  ],
]);
const EMPTIED = docOf([
  'get',
  [
    ['ge_t', 'PTCP', [1]],
    ['', 'say'],
  ],
]);

const FIELDS = { morphFields: ['Gloss'], wordFields: [], sentFields: [] };
const SELECTION = { ...FIELDS, orthographies: [] };

describe('a word’s pieces joined', () => {
  it.each(cases.joined)('$about', ({ morphemes, forms, glosses }) => {
    const word = morphemes.map(({ form, gaps, morphType = null, equalsBefore = false }) => ({
      metadata: { form, ...(gaps && { pieceGaps: gaps }), ...(equalsBefore && { equalsBefore }) },
      morphType,
    }));
    expect(joinMorphemeForms(word)).toBe(forms);
    expect(
      joinMorphemeTexts(
        word,
        morphemes.map((m) => m.gloss ?? ''),
      ),
    ).toBe(glosses);
  });
});

describe('plain text and the copies', () => {
  const [sentence] = DOC.sortedSentences;
  it('have the pieces in order', () => {
    const lines = ['ge-sag-t       k-a-t-a-b', 'PTCP-say-PTCP  write-PFV-write-PFV-write'];
    expect(formatPlain(sentence, FIELDS).split('\n')).toEqual(lines);
    expect(formatTsv(sentence, FIELDS).split('\n').slice(0, 2)).toEqual(
      lines.map((l) => l.replace(/ +/, '\t')),
    );
    expect(serializeDocumentPlain(DOC, { ...SELECTION, segmentMorphemes: true })).toContain(
      lines[0],
    );
    expect(formatGb4e(sentence, FIELDS)).toContain('ge-sag-t');
  });

  it('leave "_" without a gap list where it is', () => {
    expect(formatPlain(PLAIN.sortedSentences[0], FIELDS)).toBe('ge_t-sag\nPTCP-say');
  });

  it('write an emptied morpheme inside a gap as they do any other', () => {
    expect(formatPlain(EMPTIED.sortedSentences[0], FIELDS).split('\n')[0]).toMatch(/^ge--t/);
  });
});

it('Praat has the pieces in order', () => {
  const grid = buildTextGrid(DOC, { ...SELECTION, wordLine: 'segmented', perSpeaker: false });
  expect(JSON.stringify(grid)).toContain('ge-sag-t k-a-t-a-b');
});

describe('LaTeX', () => {
  const LAYERS = {
    orthographies: [],
    wordFields: [],
    morphFields: ['Gloss'],
    sentFields: [],
    hasMorphemes: true,
    fieldLangs: {},
    fieldRoles: {},
  };
  const selection = latexSelection(defaultLatexOptions(LAYERS), LAYERS);
  it('has the pieces in order, and small caps in each', () => {
    const tex = formatExample(DOC.sortedSentences[0], selection);
    expect(tex).toContain('ge-sag-t');
    expect(tex).toContain('k-a-t-a-b');
    expect(tex).toContain('\\textsc{ptcp}-say-\\textsc{ptcp}');
    expect(formatExample(PLAIN.sortedSentences[0], selection)).toContain('ge\\_t-sag');
  });
});

describe('CLDF', () => {
  const examples = (doc) =>
    buildCldfDataset({
      project: { name: 'P' },
      languages: { object: { name: 'German', iso639P3: 'deu' }, meta: { name: 'English' } },
      documents: [{ igtDoc: doc }],
      options: {
        glossField: 'Gloss',
        glossScope: 'morpheme',
        extras: { sentence: [], word: [], morpheme: [], orthographies: [] },
      },
    }).files.find((f) => f.path === 'examples.csv').data;
  it('has the pieces in order', () => {
    const csv = examples(DOC);
    expect(csv).toContain('ge-sag-t\tk-a-t-a-b');
    expect(csv).toContain('PTCP-say-PTCP\twrite-PFV-write-PFV-write');
    expect(examples(PLAIN)).toContain('ge_t-sag');
    expect(examples(EMPTIED)).toContain('ge--t');
  });
});

describe('ELAN', () => {
  const values = (doc, more = {}) => {
    const eaf = buildEafDocument(
      doc,
      { ...SELECTION, segmentMorphemes: true, affixMarkers: true, perSpeaker: false, ...more },
      { exportedAt: '2026-08-31T12:00:00.000Z' },
    );
    const dom = new DOMParser().parseFromString(eaf, 'text/xml');
    return Object.fromEntries(
      [...dom.getElementsByTagName('TIER')].map((t) => [
        t.getAttribute('TIER_ID').split('@')[0],
        [...t.getElementsByTagName('ANNOTATION_VALUE')].map((v) => v.textContent),
      ]),
    );
  };
  it('has one annotation a piece, with the morpheme’s values under each', () => {
    const tiers = Object.values(values(DOC));
    expect(tiers).toContainEqual(['ge-', 'sag', '-t', 'k-', 'a-', 't-', 'a', '-b']);
    expect(tiers).toContainEqual(['PTCP', 'say', 'PTCP', 'write', 'PFV', 'write', 'PFV', 'write']);
    expect(Object.values(values(DOC, { affixMarkers: false }))).toContainEqual([
      'ge',
      'sag',
      't',
      'k',
      'a',
      't',
      'a',
      'b',
    ]);
  });
  it('has one joint between pieces that touch', () => {
    const doc = docOf(['get', [['ge_t', 'PTCP', [0]]]]);
    expect(Object.values(values(doc))).toContainEqual(['ge-', 't']);
  });
  it('leaves "_" without a gap list where it is, and an emptied morpheme an empty annotation', () => {
    expect(Object.values(values(PLAIN))).toContainEqual(['ge_t', '-sag']);
    expect(Object.values(values(EMPTIED))).toContainEqual(['ge-', '', '-t']);
  });
});

describe('.flextext', () => {
  const morphs = (doc) => {
    const dom = new DOMParser().parseFromString(
      buildFlextextDocument([doc], FLEXTEXT_OPTIONS),
      'text/xml',
    );
    return [...dom.getElementsByTagName('morph')].map((m) => [
      m.getAttribute('type'),
      ...[...m.getElementsByTagName('item')]
        .filter((i) => i.getAttribute('type') !== 'hn')
        .map((i) => i.textContent),
    ]);
  };
  it('has one morph a piece, each with the gloss and the one entry’s form', () => {
    expect(morphs(DOC)).toEqual([
      ['prefix', 'ge-', 'ge- ... -t', 'PTCP'],
      [null, 'sag', 'say'],
      ['suffix', '-t', 'ge- ... -t', 'PTCP'],
      ['prefix', 'k-', 'write'],
      ['prefix', 'a-', 'PFV'],
      ['infix', '-t-', 'write'],
      ['suffix', '-a', 'PFV'],
      ['suffix', '-b', 'write'],
    ]);
  });
  it('spells an entry made in Plaid as FieldWorks does', () => {
    const entry = { ...CIRCUMFIX, metadata: { morphType: 'circumfix' } };
    const doc = docOf([
      'gesagt',
      [
        ['ge_t', 'PTCP', [1], { type: 'circumfix', entry }],
        ['sag', 'say'],
      ],
    ]);
    expect(morphs(doc)[0]).toEqual(['prefix', 'ge-', 'ge-...-t', 'PTCP']);
  });
  it('leaves "_" without a gap list where it is, and leaves out the form of an emptied morpheme', () => {
    expect(morphs(PLAIN)).toEqual([
      [null, 'ge_t', 'PTCP'],
      [null, 'sag', 'say'],
    ]);
    expect(morphs(EMPTIED).map((m) => m.slice(1))).toEqual([
      ['ge-', 'PTCP'],
      ['say'],
      ['-t', 'PTCP'],
    ]);
  });
});

describe('LIFT', () => {
  const entryOf = (item) => {
    const { lift } = buildLiftLexicon({
      vocabularies: [{ id: 'v', name: 'L', items: [item] }],
      options: { langs: { baseline: 'de', analysis: 'en' } },
      rangesHref: 'x.lift-ranges',
    });
    const dom = new DOMParser().parseFromString(lift, 'text/xml');
    const texts = (tag) =>
      [...dom.getElementsByTagName(tag)].map((n) => [
        n.getElementsByTagName('text')[0].textContent,
        ...[...n.getElementsByTagName('trait')].map((t) => t.getAttribute('value')),
      ]);
    return { form: texts('lexical-unit'), citation: texts('citation'), variants: texts('variant') };
  };
  const allomorphs = [
    ['ge-', 'prefix'],
    ['-t', 'suffix'],
  ];
  it('spells a circumfix as FieldWorks does, its pieces its allomorphs', () => {
    expect(entryOf(CIRCUMFIX)).toEqual({
      form: [['ge- ... -t']],
      citation: [],
      variants: allomorphs,
    });
    expect(entryOf({ id: 'e2', form: 'ge_t', metadata: { morphType: 'circumfix' } })).toEqual({
      form: [['ge-...-t']],
      citation: [],
      variants: allomorphs,
    });
  });
  it('keeps a citation form that says something else', () => {
    const { citation } = entryOf({ ...CIRCUMFIX, form: 'ga_t' });
    expect(citation).toEqual([['ga-...-t']]);
  });
  it('leaves "_" as it is in an entry of any other type', () => {
    expect(entryOf({ id: 'e3', form: 'ge_t', metadata: { morphType: 'stem' } })).toEqual({
      form: [['ge_t']],
      citation: [],
      variants: [],
    });
  });
});
