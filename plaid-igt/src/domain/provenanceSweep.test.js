// The contributor sweep (PROVAUDIT, gates): every write of IgtDocument runs
// on a document whose every entity is machine-made, once as a contributor
// and once as a verifier, and every entity it writes is checked against the
// table below. The table is the specification of what each write stamps. A
// write with no row fails, so a new write path states its stamp when it is
// added.
//
// What a row says, for each role:
//   contributed  every annotation it writes ends the contributor's work:
//                prov contributed, the contributor as provSource, no
//                provConfirmed.
//   reviewed     no annotation it writes is left awaiting review: each is a
//                person's (no mark) or confirmed.
//   machine      a machine write: each annotation it writes is a machine's
//                unconfirmed work.
//   none         it writes no stamp (a deletion, the document's own
//                metadata).
//   cleared      every entity it writes is left with no mark (a discard
//                resets what it keeps).
// A row with `exempt` writes nothing a stamp could go on (a read, a plan, a
// recording), and says so. `writes` names entities the write must stamp,
// for both roles or for each.
//
// Two rules hold for every row (plaid-ui's stampLedger.js judges them). The
// page shows what the server stores: the stamp keys of every entity the
// write sends are those of the ledger, a model of the server built from the
// requests. And a word or sentence token a person makes carries no mark
// (the reshape rule): only one split from a marked token is stamped.

import { beforeEach, describe, expect, it } from 'vitest';
import {
  C,
  CLEARED,
  CONFIRMED,
  MACH,
  NONE,
  PLAIN,
  entitiesOf,
  judge,
  ledger,
  sentOps,
  storedLedger,
} from '../../../plaid-ui/src/test/stampLedger.js';
import { IgtDocument } from './IgtDocument.js';
import { buildRawDoc, everyTokenId, makeIgtDoc, resetIds } from './test-helpers.js';
import { PROVENANCE_KEYS, writerPolicy } from '../../../plaid-client-js/src/provenance.js';
import {
  buildChange,
  buildReplacer,
  collectFieldRows,
  collectRespellRows,
} from '../components/projects/bulk/bulkPlan.js';
import { applyField, applyRespell, applySheet } from '../components/projects/bulk/bulkRunner.js';
import { fakeClient } from '../../../plaid-client-js/src/testing.js';
import { segmentServer } from '../test/segmentServer.js';

const ANN = { id: 'ann@x.com', isAdmin: false }; // a contributor: her work is reviewed
const VERA = { id: 'vera@x.com', isAdmin: false }; // a verifier
const MACHINE = { prov: 'inferred', provSource: 'service:igt:test', provProb: 0.6 };
const m = () => ({ ...MACHINE });

// What a write that proposes takes: a machine writer's source.
const SOURCE = 'service:igt:test';

// ---- the fixture ---------------------------------------------------------
//
// "the cat sat\ndog ran fast\nbye": three sentences, five words (w-5 "ran"
// is unanalyzed, "fast" and "bye" are no word), a morpheme on each of w-1
// to w-3, two on w-4. A POS on each of w-1 to w-4, a gloss on each morpheme, a
// translation on each of the first two sentences, a lexicon link on m-1, a
// multi-word expression over w-1 and w-2, three segments and a sentence
// link. Every one of them machine-made.

const BODY = 'the cat sat\ndog ran fast\nbye';

function fixture() {
  const raw = buildRawDoc({
    body: BODY,
    sentences: [
      { id: 's-1', begin: 0, end: 12 },
      { id: 's-2', begin: 12, end: 25 },
      { id: 's-3', begin: 25, end: 28 },
    ],
    words: [
      { id: 'w-1', begin: 0, end: 3, metadata: m() },
      { id: 'w-2', begin: 4, end: 7, metadata: m() },
      { id: 'w-3', begin: 8, end: 11, metadata: m() },
      { id: 'w-4', begin: 12, end: 15, metadata: m() },
      { id: 'w-5', begin: 16, end: 19, metadata: m() },
    ],
    morphemes: [
      { id: 'm-1', begin: 0, end: 3, precedence: 1, metadata: m() },
      { id: 'm-2', begin: 4, end: 7, precedence: 1, metadata: { ...m(), form: 'cat' } },
      { id: 'm-3', begin: 8, end: 11, precedence: 1, metadata: m() },
      { id: 'm-4', begin: 12, end: 15, precedence: 1, metadata: { ...m(), form: 'do' } },
      { id: 'm-6', begin: 12, end: 15, precedence: 2, metadata: { ...m(), form: 'g' } },
    ].map((x) => ({ text: 'text-1', ...x })),
    alignmentTokens: [
      {
        id: 'a-1',
        text: 'text-1',
        begin: 0,
        end: 7,
        metadata: { timeBegin: 0, timeEnd: 0.6, ...m() },
      },
      {
        id: 'a-3',
        text: 'text-1',
        begin: 8,
        end: 11,
        metadata: { timeBegin: 0.6, timeEnd: 1, ...m() },
      },
      {
        id: 'a-2',
        text: 'text-1',
        begin: 12,
        end: 19,
        metadata: { timeBegin: 1, timeEnd: 2, ...m() },
      },
    ],
    morphVocabs: [
      {
        id: 'v1',
        name: 'Lexicon',
        vocabLinks: [
          {
            id: 'lk-1',
            tokens: ['m-1'],
            vocabItem: { id: 'i-1', form: 'the', metadata: {} },
            metadata: m(),
          },
        ],
      },
    ],
    wordVocabs: [
      {
        id: 'v1',
        name: 'Lexicon',
        vocabLinks: [
          {
            id: 'lk-m',
            tokens: ['w-1', 'w-2'],
            vocabItem: { id: 'i-4', form: 'the cat', metadata: {} },
            metadata: m(),
          },
        ],
      },
    ],
    links: {
      ends: [
        { id: 'e-1', sentence: 's-1' },
        { id: 'e-2', sentence: 's-2' },
      ],
      relations: [
        { id: 'r-1', source: 'e-1', target: 'e-2', value: 'paraphrase of', metadata: m() },
      ],
    },
  });
  const layers = raw.textLayers[0].tokenLayers;
  const [sentL, wordL, morphL] = layers;
  for (const s of sentL.tokens) s.metadata = m();
  sentL.spanLayers[0].spans = [
    { id: 't-1', tokens: ['s-1'], value: 'The cat sat.', metadata: m() },
    { id: 't-2', tokens: ['s-2'], value: 'The dog ran.', metadata: m() },
  ];
  wordL.spanLayers[0].spans = ['w-1', 'w-2', 'w-3', 'w-4'].map((w, i) => ({
    id: `p-${i + 1}`,
    tokens: [w],
    value: i === 0 ? 'DET' : 'N',
    metadata: m(),
  }));
  morphL.spanLayers[0].spans = ['m-1', 'm-2', 'm-3', 'm-4', 'm-6'].map((x, i) => ({
    id: `g-${i + 1}`,
    tokens: [x],
    value: ['the', 'cat', 'sit', 'dog', 'SG'][i],
    metadata: m(),
  }));
  raw.textLayers[0].text.digest = 'digest-0';
  return raw;
}

const VOCABULARIES = () => ({
  v1: {
    id: 'v1',
    name: 'Lexicon',
    items: [
      { id: 'i-1', form: 'the' },
      { id: 'i-2', form: 'cat' },
      { id: 'i-3', form: 'dog ran' },
      { id: 'i-4', form: 'the cat' },
    ],
    vocabLinks: [],
  },
});

const PROJECT = {
  id: 'proj-1',
  vocabs: [{ id: 'v1' }],
  config: { plaid: { review: { users: [ANN.id] } }, igt: {} },
  maintainers: [],
  writers: [ANN.id, VERA.id],
};

// ---- the table -------------------------------------------------------------
//
// `run(doc)` makes the write. `server: 'text'` runs it against the stateful
// text server (segmentServer), for a write that edits the text.

// A write refused on the person's document (nothing there to confirm).
const REFUSED = 'refused';

const MACHINE_PROPOSALS = [{ tokenId: 'm-2', vocabItemId: 'i-2' }];
// An analysis to copy onto a word (extractAnalysis's shape): a person's,
// since a precedent that is all machine work is never copied.
const ANALYSIS = {
  word: { vocabItemId: null, fields: { POS: 'V' } },
  morphemes: [
    { form: 'ra', morphType: null, goesBy: null, vocabItemId: 'i-2', fields: { Gloss: 'run' } },
    {
      form: 'n',
      morphType: 'suffix',
      goesBy: 'suffix',
      vocabItemId: null,
      fields: { Gloss: 'PST' },
    },
  ],
};
const analysisOf = () => structuredClone(ANALYSIS);

const TABLE = {
  // spans.js
  updateTokenSpan: {
    run: (d) => d.updateTokenSpan('w-1', 'POS', 'PRON'),
    contributor: C,
    verifier: PLAIN,
  },
  updateSentenceSpan: {
    run: (d) => d.updateSentenceSpan('s-1', 'Translation', 'A cat sat.'),
    contributor: C,
    verifier: PLAIN,
  },
  updateMorphemeSpan: {
    run: (d) => d.updateMorphemeSpan('m-2', 'Gloss', 'feline'),
    contributor: C,
    verifier: PLAIN,
  },
  discardSentenceSpan: {
    run: (d) => d.discardSentenceSpan('s-1', 'Translation'),
    contributor: NONE,
    verifier: NONE,
  },
  confirmSentenceSpan: {
    run: (d) => d.confirmSentenceSpan('s-1', 'Translation'),
    contributor: C,
    verifier: CONFIRMED,
    person: { contributor: NONE, verifier: NONE },
  },

  // tokens.js
  // An orthography is a key of the word token, and word tokens are not
  // stamped (the convention): the line carries no mark of its own.
  updateOrthography: {
    run: (d) => d.updateOrthography('w-1', 'IPA', 'ðə'),
    contributor: NONE,
    verifier: NONE,
  },
  // The respelled word's sole morpheme form follows it, stamped, and so is
  // the segment whose text it changes, as a Baseline save stamps it.
  respellWord: {
    run: (d) => d.respellWord('w-2', 'cot'),
    writes: ['a-1'],
    contributor: C,
    verifier: PLAIN,
  },
  splitToken: {
    run: (d) => d.splitToken('w-3', 1),
    contributor: C,
    verifier: CONFIRMED,
    person: { contributor: PLAIN },
  },
  // The two POS values join into one span, which a contributor's merge
  // makes theirs (PROVAUDIT A1). A verifier's leaves it as the server's join
  // marks it, here a machine's: joining is not vouching for the values.
  mergeTokens: {
    run: (d) => d.mergeTokens(['w-1', 'w-2']),
    writes: { contributor: ['w-1', 'p-1'], verifier: ['w-1'] },
    contributor: C,
    verifier: CONFIRMED,
  },
  // The same merge, with the space between them deleted: the segment whose
  // text that changes is stamped as a respell's is, so a verifier's write
  // leaves two kinds of mark (analyzeWords.test.js holds each to its own).
  joinWithNextWord: {
    run: (d) => d.joinWithNextWord('w-1'),
    writes: { contributor: ['w-1', 'p-1', 'a-1'], verifier: ['w-1', 'a-1'] },
    contributor: C,
    verifier: null,
  },
  deleteToken: { run: (d) => d.deleteToken('w-3'), contributor: NONE, verifier: NONE },
  createToken: { run: (d) => d.createToken(20, 24), contributor: NONE, verifier: NONE },
  tokenize: { run: (d) => d.tokenize(), contributor: NONE, verifier: NONE },
  clearTokens: { run: (d) => d.clearTokens(), contributor: NONE, verifier: NONE },

  // sentences.js
  mergeSentence: {
    run: (d) => d.mergeSentence('s-2'),
    writes: ['s-1'],
    contributor: C,
    verifier: CONFIRMED,
  },
  splitSentence: {
    run: (d) => d.splitSentence(4),
    contributor: C,
    verifier: CONFIRMED,
    person: { contributor: PLAIN },
  },
  sentenceSplitLoss: { exempt: 'a read: what a split would delete' },
  splitSentencesAt: {
    run: (d) => d.splitSentencesAt([4]),
    contributor: C,
    verifier: CONFIRMED,
    person: { contributor: PLAIN },
  },
  clearSentences: {
    run: (d) => d.clearSentences(),
    contributor: C,
    verifier: CONFIRMED,
    person: { contributor: PLAIN },
  },

  // morphemes.js
  createMorphemes: {
    run: (d) => d.createMorphemes('w-5', ['ra', 'n']),
    contributor: C,
    verifier: PLAIN,
  },
  splitMorpheme: { run: (d) => d.splitMorpheme('m-2', 'c', 'at'), contributor: C, verifier: PLAIN },
  splitMorphemeMulti: {
    run: (d) => d.splitMorphemeMulti('m-2', ['c', 'a', 't']),
    contributor: C,
    verifier: PLAIN,
  },
  mergeMorphemes: { run: (d) => d.mergeMorphemes('m-6'), contributor: C, verifier: PLAIN },
  deleteMorpheme: { run: (d) => d.deleteMorpheme('m-6'), contributor: NONE, verifier: NONE },
  // m-4 and m-6 are one word's two morphemes.
  continueMorphemeAt: {
    run: (d) => d.continueMorphemeAt('m-4', 'm-6'),
    contributor: C,
    verifier: PLAIN,
  },
  separateMorpheme: {
    run: async (d) => {
      await d.continueMorphemeAt('m-4', 'm-6');
      return d.separateMorpheme('m-4');
    },
    contributor: C,
    verifier: PLAIN,
  },
  updateMorphemeForm: {
    run: (d) => d.updateMorphemeForm('m-1', 'tha'),
    contributor: C,
    verifier: PLAIN,
  },
  setMorphemeType: {
    run: (d) => d.setMorphemeType('m-1', 'prefix'),
    contributor: C,
    verifier: CONFIRMED,
  },

  // vocab.js
  confirmVocabLink: {
    run: (d) => d.confirmVocabLink('m-1'),
    contributor: C,
    verifier: CONFIRMED,
    person: { contributor: REFUSED, verifier: REFUSED },
  },
  linkVocab: { run: (d) => d.linkVocab('m-2', 'i-2'), contributor: C, verifier: PLAIN },
  // A new gloss with a new link: both a verifier's own values.
  setMorphemePair: {
    run: (d) => d.setMorphemePair('m-2', { field: 'Gloss', value: 'feline', itemId: 'i-2' }),
    contributor: C,
    verifier: PLAIN,
  },
  linkVocabMany: {
    run: (d) => d.linkVocabMany(['m-2', 'm-3'], 'i-2'),
    contributor: C,
    verifier: PLAIN,
  },
  unlinkVocab: { run: (d) => d.unlinkVocab('m-1'), contributor: NONE, verifier: NONE },
  setVocabItemMorphType: {
    run: (d) => d.setVocabItemMorphType('v1', 'i-1', 'prefix'),
    contributor: NONE,
    verifier: NONE,
  },
  linkMwe: { run: (d) => d.linkMwe(['w-2', 'w-3'], 'i-3'), contributor: C, verifier: PLAIN },
  createAndLinkMwe: {
    run: (d) => d.createAndLinkMwe(['w-2', 'w-3'], 'v1', 'cat sat'),
    contributor: C,
    verifier: PLAIN,
  },
  relinkMwe: { run: (d) => d.relinkMwe('lk-m', 'i-3'), contributor: C, verifier: PLAIN },
  // Re-covering a multi-word expression is not vouching for its link: a
  // verifier's leaves a machine one unconfirmed (PROVAUDIT B4, Q5, left out
  // of this round).
  setMweMembers: {
    run: (d) => d.setMweMembers('lk-m', ['w-1', 'w-2', 'w-3']),
    contributor: C,
    verifier: MACH,
    person: { verifier: PLAIN },
  },
  unlinkMwe: { run: (d) => d.unlinkMwe('lk-m'), contributor: NONE, verifier: NONE },
  confirmMweLink: {
    run: (d) => d.confirmMweLink('lk-m'),
    contributor: C,
    verifier: CONFIRMED,
    person: { contributor: REFUSED, verifier: REFUSED },
  },
  createAndLinkVocabItem: {
    run: (d) => d.createAndLinkVocabItem('m-2', 'v1', 'kat'),
    contributor: C,
    verifier: PLAIN,
  },

  // document.js
  // The segment whose words were retyped is stamped (PROVAUDIT B2).
  saveBaselineText: {
    run: (d) => d.saveBaselineText(BODY.replace('cat', 'cot')),
    server: 'text',
    writes: ['a-1'],
    contributor: C,
    verifier: PLAIN,
  },
  makeSentences: { exempt: 'the line sentences of a text that has none, which hold no value' },
  editBaselineText: {
    run: (d) =>
      d.editBaselineText({
        base: d.body,
        digest: d.layerInfo.primaryTextLayer.text.digest,
        gaps: [{ start: 4, end: 7, value: 'cot' }],
      }),
    server: 'text',
    writes: ['a-1'],
    contributor: C,
    verifier: PLAIN,
  },
  patchMetadata: {
    run: (d) => d.patchMetadata([{ op: 'set', path: ['note'], value: 'x' }]),
    contributor: NONE,
    verifier: NONE,
  },
  setMetadataKeys: {
    run: (d) => d.setMetadataKeys({ note: 'x' }),
    contributor: NONE,
    verifier: NONE,
  },
  saveNameAndMetadata: {
    run: (d) => d.saveNameAndMetadata('Doc', { note: 'x' }),
    contributor: NONE,
    verifier: NONE,
  },
  uploadMedia: { exempt: 'a recording: no annotation, and no stamp' },
  deleteMedia: { run: (d) => d.deleteMedia(), contributor: NONE, verifier: NONE },

  // alignment.js
  createAlignment: {
    run: (d) => d.createAlignment({ text: 'slowly', timeBegin: 4, timeEnd: 5 }),
    server: 'text',
    contributor: C,
    verifier: PLAIN,
  },
  editAlignment: {
    run: (d) => d.editAlignment('a-1', { text: 'the cot', timeBegin: 0, timeEnd: 0.6 }),
    server: 'text',
    writes: ['a-1'],
    contributor: C,
    verifier: PLAIN,
  },
  alignBaseline: {
    run: (d) => d.alignBaseline({ begin: 20, end: 24, timeBegin: 2, timeEnd: 3 }),
    contributor: C,
    verifier: PLAIN,
  },
  segmentDeleteLoss: { exempt: 'a read: what a delete would take' },
  segmentEditLoss: { exempt: 'a read: what an edit would take' },
  deleteAlignment: { run: (d) => d.deleteAlignment('a-2'), contributor: NONE, verifier: NONE },
  deleteAlignments: { run: (d) => d.deleteAlignments(['a-2']), contributor: NONE, verifier: NONE },
  segmentTimesProblem: { exempt: 'a read: why times are refused' },
  // Touching a machine segment counts as checking it (PROVAUDIT C1, C2, C3):
  // ruled 2026-12-11.
  updateAlignmentBounds: {
    run: (d) => d.updateAlignmentBounds('a-1', { timeBegin: 0, timeEnd: 0.5 }),
    contributor: C,
    verifier: CONFIRMED,
  },
  updateAlignmentSpeaker: {
    run: (d) => d.updateAlignmentSpeaker('a-1', 'A'),
    contributor: C,
    verifier: CONFIRMED,
  },
  confirmAlignment: {
    run: (d) => d.confirmAlignment('a-1'),
    contributor: C,
    verifier: CONFIRMED,
    person: { contributor: NONE, verifier: NONE },
  },
  segmentSplitPlan: { exempt: 'a read: where a split would cut' },
  splitSegment: {
    run: (d) => d.splitSegment('a-1', { time: 0.3, at: 4 }),
    contributor: C,
    verifier: CONFIRMED,
  },
  segmentMergePlan: { exempt: 'a read: what a merge would join' },
  mergeSegment: { run: (d) => d.mergeSegment('a-1'), contributor: C, verifier: CONFIRMED },
  clearAlignments: { run: (d) => d.clearAlignments(), contributor: NONE, verifier: NONE },
  watchRecording: { exempt: 'a read: the recording the page plays' },
  takeRecordingRefusal: { exempt: 'a read: a refusal the recording check kept' },

  // analysisCopy.js
  acceptSuggestions: {
    run: (d) =>
      d.acceptSuggestions({
        analyses: [{ wordTokenId: 'w-5', form: 'ran', analysis: analysisOf(d, 'w-2') }],
        links: MACHINE_PROPOSALS,
        analysisRule: { source: SOURCE, ref: 'builtin:analysis-copy' },
        linkRule: { source: SOURCE, ref: 'builtin:precedent' },
      }),
    contributor: MACH,
    verifier: MACH,
  },
  adoptWordAnalysis: {
    run: (d) => d.adoptWordAnalysis('w-5', analysisOf(d, 'w-2'), d.adoptStamp(SOURCE)),
    contributor: C,
    verifier: CONFIRMED,
    // A rule's answer a person took, wherever it is taken: the stamp says so.
    person: { contributor: C, verifier: CONFIRMED },
  },
  applyAnalysisToWords: {
    run: (d) => d.applyAnalysisToWords(['w-5'], analysisOf(d, 'w-2')),
    contributor: C,
    verifier: PLAIN,
  },
  bulkReplaceAnalyses: {
    run: (d) => d.bulkReplaceAnalyses([{ wordTokenId: 'w-3', analysis: analysisOf(d, 'w-2') }]),
    contributor: C,
    verifier: PLAIN,
  },
  // The machine pieces go, and a first morpheme is reset with its marks.
  canDiscardWord: { exempt: 'a read: whether a discard would change anything' },
  discardWordAnalysis: {
    run: (d) => d.discardWordAnalysis('w-1'),
    contributor: CLEARED,
    verifier: CLEARED,
  },
  wordAdoptionsWritten: { exempt: 'a read: what an adoption would write' },
  confirmWordAnalysis: {
    run: (d) => d.confirmWordAnalysis('w-1'),
    contributor: C,
    verifier: CONFIRMED,
    person: { contributor: NONE, verifier: NONE },
  },
  confirmWordCell: {
    run: (d) => d.confirmWordCell({ scope: 'word', spanId: 'p-1' }),
    contributor: C,
    verifier: CONFIRMED,
    person: { contributor: NONE, verifier: NONE },
  },

  // sentenceLinks.js
  // A sentence link is a person's, a contributor's included: it is never
  // stamped (sentenceLinks.js).
  linkSentences: {
    run: (d) => d.linkSentences('s-3', 's-1', 'paraphrase of'),
    contributor: NONE,
    verifier: NONE,
  },
  relabelSentenceLink: {
    run: (d) => d.relabelSentenceLink('r-1', 'ungrammatical form of'),
    contributor: NONE,
    verifier: NONE,
  },
  removeSentenceLink: {
    run: (d) => d.removeSentenceLink('r-1'),
    contributor: NONE,
    verifier: NONE,
  },
};

// ---- the run ----------------------------------------------------------------

const SUBSTRATE = new Set(['sentL', 'wordL']);

// The fixture with every provenance key taken off: a document all of whose
// entities are a person's.
function personal(raw) {
  const walk = (x) => {
    if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === 'object') {
      if (x.metadata && typeof x.metadata === 'object')
        for (const k of PROVENANCE_KEYS) delete x.metadata[k];
      Object.values(x).forEach(walk);
    }
  };
  walk(raw);
  return raw;
}

function open(user, server, person) {
  const raw = person ? personal(fixture()) : fixture();
  const text = server === 'text' ? segmentServer(raw) : null;
  let doc = null;
  // A read after a write answers what the page shows: what the ledger
  // checks is the requests, not what a reload brings back.
  const reads = {
    'documents.get': () => structuredClone(doc.raw),
    'projects.get': () => PROJECT,
    'vocabLayers.get': (id) => {
      const { vocabLinks: _links, ...rest } = VOCABULARIES()[id] ?? { id, items: [] };
      return { ...rest, project: PROJECT.id };
    },
    query: () => ({ results: [] }),
  };
  const client = text
    ? text.client
    : fakeClient({ answer: ({ kind, args }) => reads[kind]?.(...args) });
  doc = makeIgtDoc({
    raw: text ? structuredClone(text.stored) : raw,
    client,
    user,
    project: PROJECT,
    vocabularies: VOCABULARIES(),
  });
  doc._writes._retryDelay = () => 5;
  return { doc, client, text };
}

const pageOf = (doc) => entitiesOf(doc.raw, doc._vocabularies);

// What a row expects on the all-person document: its `person` word for
// the role, else a contributor's own word, and for a verifier no mark (a
// verifier's write never puts one on a person's entity). A word that says no
// stamp or a machine's stays.
function personExpected(row, role) {
  if (row.person?.[role]) return row.person[role];
  if (role === 'contributor') return row.contributor;
  return [C, CONFIRMED].includes(row.verifier) ? PLAIN : row.verifier;
}

async function sweep(row, user, person = false) {
  resetIds();
  const { doc, client, text } = open(user, row.server, person);
  const errors = [];
  doc.onError = (message) => errors.push(message);
  const before = pageOf(doc);
  const result = await row.run(doc);
  await doc._writes.whenIdle();
  const server = text
    ? storedLedger(before, entitiesOf(text.stored))
    : ledger(before, sentOps(client.requests));
  const role = user === ANN ? 'contributor' : 'verifier';
  const expected = person ? personExpected(row, role) : row[role];
  // The entities a row names are written on the machine document. On a
  // person's, a verifier's write leaves them as they were.
  const writes = person
    ? row.person?.writes?.[role]
    : Array.isArray(row.writes)
      ? row.writes
      : row.writes?.[role];
  const problems =
    result === false || errors.length ? [`refused: ${errors.join('; ') || 'false'}`] : [];
  if (expected === REFUSED)
    return result === false && !client.requests.length ? [] : ['planned a write'];
  return problems.concat(
    judge({
      before,
      page: pageOf(doc),
      server,
      expected,
      writes,
      substrate: SUBSTRATE,
      me: ANN.id,
    }),
  );
}

beforeEach(() => resetIds());

describe('the contributor sweep', () => {
  it('has a row for every write of IgtDocument, and none for a write that is gone', () => {
    expect(Object.keys(TABLE).sort()).toEqual([...IgtDocument.WRITES].sort());
  });

  const rows = Object.entries(TABLE).filter(([, row]) => !row.exempt);
  it.each(rows)('%s, as a contributor', async (name, row) => {
    expect(await sweep(row, ANN)).toEqual([]);
  });
  it.each(rows)('%s, as a verifier', async (name, row) => {
    expect(await sweep(row, VERA)).toEqual([]);
  });
  it.each(rows)("%s, as a contributor, on a person's document", async (name, row) => {
    expect(await sweep(row, ANN, true)).toEqual([]);
  });
  it.each(rows)("%s, as a verifier, on a person's document", async (name, row) => {
    expect(await sweep(row, VERA, true)).toEqual([]);
  });
});

// ---- Bulk Edit ----------------------------------------------------------------
//
// Bulk Edit's three writes run headless against the client, on the
// documents it reads, so they are no writes of IgtDocument: each runs here on
// the fixture as the screen plans it, and what it sends is judged as the
// rows above are. Nothing is shown before the answer, so the page is the
// server.

const posLayer = (doc) => doc.layerInfo.spanLayers.word.find((l) => l.name === 'POS').id;

const BULK = {
  // The respelled form follows the word, and the segment over it is stamped.
  respell: {
    run: (client, doc, writer) =>
      applyRespell(
        client,
        {
          rows: collectRespellRows(doc, buildReplacer('cat', 'exact', 'cot').apply),
          lexiconRows: [],
          versions: { [doc.id]: doc.version },
        },
        { writer, includeMorphemes: true, label: 'Respell' },
      ),
    writes: ['m-2', 'a-1'],
    contributor: C,
    verifier: PLAIN,
  },
  replace: {
    run: (client, doc, writer) =>
      applyField(
        client,
        {
          rows: collectFieldRows(
            doc,
            { kind: 'span', scope: 'word', field: 'POS', layerId: posLayer(doc) },
            buildChange({ action: 'replace', find: 'N', matchType: 'exact', repl: 'NOUN' }),
            everyTokenId(doc),
          ),
          versions: { [doc.id]: doc.version },
        },
        { writer, label: 'Replace' },
      ),
    writes: ['p-2'],
    contributor: C,
    verifier: PLAIN,
  },
  // A value set over one held and on words that have none.
  set: {
    run: (client, doc, writer) =>
      applyField(
        client,
        {
          rows: collectFieldRows(
            doc,
            { kind: 'span', scope: 'word', field: 'POS', layerId: posLayer(doc) },
            buildChange({ action: 'set', value: 'ADJ' }),
            new Set(['w-2', 'w-5']),
          ),
          versions: { [doc.id]: doc.version },
        },
        { writer, action: 'set', label: 'Set POS' },
      ),
    writes: ['p-2'],
    contributor: C,
    verifier: PLAIN,
  },
  // A spreadsheet's fill: a changed value and a new one.
  fill: {
    run: (client, doc, writer) => {
      const layerId = posLayer(doc);
      const p2 = doc.raw.textLayers[0].tokenLayers[1].spanLayers[0].spans[1];
      return applySheet(
        client,
        {
          rows: [
            {
              id: 'r-1',
              docId: doc.id,
              kind: 'update',
              spanId: 'p-2',
              tokenId: 'w-2',
              layerId,
              old: 'N',
              new: 'ADJ',
              metadata: p2.metadata,
            },
            {
              id: 'r-2',
              docId: doc.id,
              kind: 'create',
              tokenId: 'w-5',
              layerId,
              old: null,
              new: 'V',
            },
          ],
          versions: { [doc.id]: doc.version },
        },
        { writer, label: 'Update from a spreadsheet' },
      );
    },
    writes: ['p-2'],
    contributor: C,
    verifier: PLAIN,
  },
};

async function bulkSweep(row, user, person = false) {
  resetIds();
  const { doc, client } = open(user, null, person);
  const before = pageOf(doc);
  const writer = writerPolicy(user === ANN ? ANN.id : null);
  await row.run(client, doc, writer);
  const server = ledger(before, sentOps(client.requests));
  const page = new Map(
    [...server.held]
      .filter(([id]) => !server.deleted.has(id))
      .map(([id, metadata]) => [id, { kind: before.get(id)?.kind ?? 'new', metadata }]),
  );
  const role = user === ANN ? 'contributor' : 'verifier';
  return judge({
    before,
    page,
    server,
    expected: person && role === 'verifier' ? PLAIN : row[role],
    writes: person && role === 'verifier' ? [] : row.writes,
    substrate: SUBSTRATE,
    me: ANN.id,
  });
}

describe('the contributor sweep of Bulk Edit', () => {
  const rows = Object.entries(BULK);
  it.each(rows)('%s, as a contributor', async (name, row) => {
    expect(await bulkSweep(row, ANN)).toEqual([]);
  });
  it.each(rows)('%s, as a verifier', async (name, row) => {
    expect(await bulkSweep(row, VERA)).toEqual([]);
  });
  it.each(rows)("%s, as a contributor, on a person's document", async (name, row) => {
    expect(await bulkSweep(row, ANN, true)).toEqual([]);
  });
  it.each(rows)("%s, as a verifier, on a person's document", async (name, row) => {
    expect(await bulkSweep(row, VERA, true)).toEqual([]);
  });
});
