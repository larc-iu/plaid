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
// Two rules hold for every row. The page shows what the server stores: the
// stamp keys (prov, provSource, provConfirmed) of every entity the write
// sends are those of the ledger, a model of the server built from the
// requests. And a word or sentence token a person makes carries no mark
// (the reshape rule): only one split from a marked token is stamped.

import { beforeEach, describe, expect, it } from 'vitest';
import { PROV, PROVENANCE_KEYS, applyMetadataOps, provState } from '@larc-iu/plaid-client';
import { IgtDocument } from './IgtDocument.js';
import { buildRawDoc, makeIgtDoc, resetIds } from './test-helpers.js';
import { fakeClient } from '../../../plaid-client-js/src/testing.js';
import { segmentServer } from '../test/segmentServer.js';

const ANN = { id: 'ann@x.com', isAdmin: false }; // a contributor: her work is reviewed
const VERA = { id: 'vera@x.com', isAdmin: false }; // a verifier
const MACHINE = { prov: 'inferred', provSource: 'service:igt:test', provProb: 0.6 };
const m = () => ({ ...MACHINE });

const C = 'contributed';
const R = 'reviewed';
const MACH = 'machine';
const NONE = 'none';
const CLEARED = 'cleared';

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

export const TABLE = {
  // spans.js
  updateTokenSpan: {
    run: (d) => d.updateTokenSpan('w-1', 'POS', 'PRON'),
    contributor: C,
    verifier: R,
  },
  updateSentenceSpan: {
    run: (d) => d.updateSentenceSpan('s-1', 'Translation', 'A cat sat.'),
    contributor: C,
    verifier: R,
  },
  updateMorphemeSpan: {
    run: (d) => d.updateMorphemeSpan('m-2', 'Gloss', 'feline'),
    contributor: C,
    verifier: R,
  },
  discardSentenceSpan: {
    run: (d) => d.discardSentenceSpan('s-1', 'Translation'),
    contributor: NONE,
    verifier: NONE,
  },
  confirmSentenceSpan: {
    run: (d) => d.confirmSentenceSpan('s-1', 'Translation'),
    contributor: C,
    verifier: R,
  },

  // tokens.js
  // An orthography is a key of the word token, and word tokens are not
  // stamped (the convention): the line carries no mark of its own.
  updateOrthography: {
    run: (d) => d.updateOrthography('w-1', 'IPA', 'ðə'),
    contributor: NONE,
    verifier: NONE,
  },
  // The respelled word's sole morpheme form follows it, stamped. The segment
  // around the word is not stamped, though its text changed (PROVFIX: a
  // question for the owner, as a Baseline save stamps it).
  respellWord: { run: (d) => d.respellWord('w-2', 'cot'), contributor: C, verifier: R },
  splitToken: { run: (d) => d.splitToken('w-3', 1), contributor: C, verifier: R },
  // The two POS values join into one span, which a contributor's merge
  // makes theirs (PROVAUDIT A1). A verifier's leaves it as the server's join
  // marks it, here a machine's: joining is not vouching for the values.
  mergeTokens: {
    run: (d) => d.mergeTokens(['w-1', 'w-2']),
    writes: { contributor: ['w-1', 'p-1'], verifier: ['w-1'] },
    contributor: C,
    verifier: R,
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
    verifier: R,
  },
  splitSentence: { run: (d) => d.splitSentence(4), contributor: C, verifier: R },
  sentenceSplitLoss: { exempt: 'a read: what a split would delete' },
  splitSentencesAt: { run: (d) => d.splitSentencesAt([4]), contributor: C, verifier: R },
  clearSentences: { run: (d) => d.clearSentences(), contributor: C, verifier: R },

  // morphemes.js
  createMorpheme: { run: (d) => d.createMorpheme('w-5', 'ran'), contributor: C, verifier: R },
  createMorphemes: {
    run: (d) => d.createMorphemes('w-5', ['ra', 'n']),
    contributor: C,
    verifier: R,
  },
  splitMorpheme: { run: (d) => d.splitMorpheme('m-2', 'c', 'at'), contributor: C, verifier: R },
  splitMorphemeMulti: {
    run: (d) => d.splitMorphemeMulti('m-2', ['c', 'a', 't']),
    contributor: C,
    verifier: R,
  },
  mergeMorphemes: { run: (d) => d.mergeMorphemes('m-6'), contributor: C, verifier: R },
  deleteMorpheme: { run: (d) => d.deleteMorpheme('m-6'), contributor: NONE, verifier: NONE },
  updateMorphemeForm: {
    run: (d) => d.updateMorphemeForm('m-1', 'tha'),
    contributor: C,
    verifier: R,
  },
  setMorphemeType: { run: (d) => d.setMorphemeType('m-1', 'prefix'), contributor: C, verifier: R },

  // vocab.js
  bulkLinkVocab: {
    run: (d) => d.bulkLinkVocab(MACHINE_PROPOSALS, SOURCE),
    contributor: MACH,
    verifier: MACH,
  },
  confirmVocabLink: { run: (d) => d.confirmVocabLink('m-1'), contributor: C, verifier: R },
  linkVocab: { run: (d) => d.linkVocab('m-2', 'i-2'), contributor: C, verifier: R },
  setMorphemePair: {
    run: (d) => d.setMorphemePair('m-2', { field: 'Gloss', value: 'cat', itemId: 'i-2' }),
    contributor: C,
    verifier: R,
  },
  linkVocabMany: {
    run: (d) => d.linkVocabMany(['m-2', 'm-3'], 'i-2'),
    contributor: C,
    verifier: R,
  },
  unlinkVocab: { run: (d) => d.unlinkVocab('m-1'), contributor: NONE, verifier: NONE },
  setVocabItemMorphType: {
    run: (d) => d.setVocabItemMorphType('v1', 'i-1', 'prefix'),
    contributor: NONE,
    verifier: NONE,
  },
  linkMwe: { run: (d) => d.linkMwe(['w-2', 'w-3'], 'i-3'), contributor: C, verifier: R },
  createAndLinkMwe: {
    run: (d) => d.createAndLinkMwe(['w-2', 'w-3'], 'v1', 'cat sat'),
    contributor: C,
    verifier: R,
  },
  relinkMwe: { run: (d) => d.relinkMwe('lk-m', 'i-3'), contributor: C, verifier: R },
  // Re-covering a multi-word expression is not vouching for its link: a
  // verifier's leaves a machine one unconfirmed (PROVAUDIT B4, Q5, left out
  // of this round).
  setMweMembers: {
    run: (d) => d.setMweMembers('lk-m', ['w-1', 'w-2', 'w-3']),
    contributor: C,
    verifier: MACH,
  },
  unlinkMwe: { run: (d) => d.unlinkMwe('lk-m'), contributor: NONE, verifier: NONE },
  confirmMweLink: { run: (d) => d.confirmMweLink('lk-m'), contributor: C, verifier: R },
  bulkLinkMwes: {
    run: (d) => d.bulkLinkMwes([{ tokenIds: ['w-2', 'w-3'], vocabItemId: 'i-3' }], SOURCE),
    contributor: MACH,
    verifier: MACH,
  },
  createAndLinkVocabItem: {
    run: (d) => d.createAndLinkVocabItem('m-2', 'v1', 'kat'),
    contributor: C,
    verifier: R,
  },

  // document.js
  // The segment whose words were retyped is stamped (PROVAUDIT B2).
  saveBaselineText: {
    run: (d) => d.saveBaselineText(BODY.replace('cat', 'cot')),
    server: 'text',
    writes: ['a-1'],
    contributor: C,
    verifier: R,
  },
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
    verifier: R,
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
    verifier: R,
  },
  editAlignment: {
    run: (d) => d.editAlignment('a-1', { text: 'the cot', timeBegin: 0, timeEnd: 0.6 }),
    server: 'text',
    writes: ['a-1'],
    contributor: C,
    verifier: R,
  },
  alignBaseline: {
    run: (d) => d.alignBaseline({ begin: 20, end: 24, timeBegin: 2, timeEnd: 3 }),
    contributor: C,
    verifier: R,
  },
  segmentDeleteLoss: { exempt: 'a read: what a delete would take' },
  segmentEditLoss: { exempt: 'a read: what an edit would take' },
  deleteAlignment: { run: (d) => d.deleteAlignment('a-2'), contributor: NONE, verifier: NONE },
  deleteAlignments: { run: (d) => d.deleteAlignments(['a-2']), contributor: NONE, verifier: NONE },
  segmentTimesProblem: { exempt: 'a read: why times are refused' },
  // Touching a machine segment counts as checking it, and no accept key is
  // added (PROVAUDIT C1, C2, C3): ruled 2026-12-11.
  updateAlignmentBounds: {
    run: (d) => d.updateAlignmentBounds('a-1', { timeBegin: 0, timeEnd: 0.5 }),
    contributor: C,
    verifier: R,
  },
  updateAlignmentSpeaker: {
    run: (d) => d.updateAlignmentSpeaker('a-1', 'A'),
    contributor: C,
    verifier: R,
  },
  segmentSplitPlan: { exempt: 'a read: where a split would cut' },
  splitSegment: {
    run: (d) => d.splitSegment('a-1', { time: 0.3, at: 4 }),
    contributor: C,
    verifier: R,
  },
  segmentMergePlan: { exempt: 'a read: what a merge would join' },
  mergeSegment: { run: (d) => d.mergeSegment('a-1'), contributor: C, verifier: R },
  clearAlignments: { run: (d) => d.clearAlignments(), contributor: NONE, verifier: NONE },
  watchRecording: { exempt: 'a read: the recording the page plays' },
  takeRecordingRefusal: { exempt: 'a read: a refusal the recording check kept' },

  // analysisCopy.js
  bulkApplyAnalyses: {
    run: (d) =>
      d.bulkApplyAnalyses(
        [{ wordTokenId: 'w-5', form: 'ran', analysis: analysisOf(d, 'w-2') }],
        SOURCE,
      ),
    contributor: MACH,
    verifier: MACH,
  },
  applyAnalysisToWords: {
    run: (d) => d.applyAnalysisToWords(['w-5'], analysisOf(d, 'w-2')),
    contributor: C,
    verifier: R,
  },
  bulkReplaceAnalyses: {
    run: (d) => d.bulkReplaceAnalyses([{ wordTokenId: 'w-3', analysis: analysisOf(d, 'w-2') }]),
    contributor: C,
    verifier: R,
  },
  // The machine pieces go, and a first morpheme is reset with its marks.
  discardWordAnalysis: {
    run: (d) => d.discardWordAnalysis('w-1'),
    contributor: CLEARED,
    verifier: CLEARED,
  },
  wordAdoptionsWritten: { exempt: 'a read: what an adoption would write' },
  confirmWordAnalysis: { run: (d) => d.confirmWordAnalysis('w-1'), contributor: C, verifier: R },
  confirmWordCell: {
    run: (d) => d.confirmWordCell({ scope: 'word', spanId: 'p-1' }),
    contributor: C,
    verifier: R,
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

// ---- the ledger: the server, as far as stamps go ---------------------------

const STAMP_KEYS = [PROV.key, PROV.sourceKey, PROV.confirmedKey];
const stampOf = (md) =>
  Object.fromEntries(STAMP_KEYS.filter((k) => md?.[k] != null).map((k) => [k, md[k]]));
const provOnly = (md) =>
  Object.fromEntries(PROVENANCE_KEYS.filter((k) => md?.[k] != null).map((k) => [k, md[k]]));

// Every entity of the document and its vocabularies, by id, with its metadata.
function entitiesOf(doc) {
  const out = new Map();
  const raw = doc.raw;
  for (const tl of raw.textLayers || []) {
    for (const tokL of tl.tokenLayers || []) {
      for (const t of tokL.tokens || [])
        out.set(t.id, { kind: tokL.id, metadata: t.metadata || {} });
      for (const sl of tokL.spanLayers || []) {
        for (const s of sl.spans || []) out.set(s.id, { kind: 'span', metadata: s.metadata || {} });
        for (const rl of sl.relationLayers || []) {
          for (const r of rl.relations || [])
            out.set(r.id, { kind: 'relation', metadata: r.metadata || {} });
        }
      }
    }
  }
  for (const v of Object.values(doc._vocabularies || {})) {
    for (const l of v.vocabLinks || [])
      out.set(l.id, { kind: 'vocabLink', metadata: l.metadata || {} });
  }
  return out;
}

// The requests a write sent, each batch opened into its operations, as
// `{method, kind, id, sub, body}`.
function sentOps(requests) {
  const ops = [];
  const one = (method, path, body) => {
    const [, kind, id, sub] =
      path.split('?')[0].match(/^\/api\/v1\/([a-z-]+)(?:\/([^/]+))?(?:\/([a-z-]+))?/) || [];
    if (kind) ops.push({ method, kind, id, sub, body });
  };
  for (const r of requests) {
    if (r.path === '/api/v1/batch')
      for (const o of r.operations || []) one(o.method, o.path, o.body);
    else one(r.method, r.path, r.body);
  }
  return ops;
}

// What the server holds after `ops`, as far as metadata goes: `before` with
// each create, patch, split, merge and delete applied. Splits copy the
// provenance keys to the new half (the layers' preserveOnSplit). Returns
// {held, touched, deleted, madeTokens, splitFrom}.
function ledger(before, ops) {
  const held = new Map([...before].map(([id, e]) => [id, structuredClone(e.metadata)]));
  const touched = new Set();
  const deleted = new Set();
  const madeTokens = new Set();
  const splitFrom = new Map();
  const set = (id, md) => {
    held.set(id, md || {});
    touched.add(id);
    deleted.delete(id);
  };
  const patch = (id, ops2) => {
    if (!Array.isArray(ops2) || !ops2.length) return;
    held.set(id, applyMetadataOps(held.get(id) || {}, ops2));
    touched.add(id);
  };
  for (const { method, kind, id, sub, body } of ops) {
    if (method === 'POST' && !id) {
      set(body?.id, body?.metadata);
      if (kind === 'tokens') madeTokens.add(body?.id);
    } else if (method === 'POST' && id === 'bulk') {
      for (const e of body || []) {
        set(e.id, e.metadata);
        if (kind === 'tokens') madeTokens.add(e.id);
      }
    } else if (method === 'PATCH' && sub === 'metadata') patch(id, body);
    else if ((method === 'PATCH' || method === 'PUT') && id === 'bulk') {
      for (const e of body || []) patch(e.id, e.metadata);
    } else if ((method === 'PATCH' || method === 'PUT') && id && !sub) patch(id, body?.metadata);
    else if (method === 'POST' && sub === 'split') {
      set(body.id, provOnly(held.get(id)));
      splitFrom.set(body.id, id);
    } else if (method === 'POST' && sub === 'merge') deleted.add(body?.['other-token-id']);
    else if (method === 'DELETE' && id === 'bulk') for (const x of body || []) deleted.add(x);
    else if (method === 'DELETE' && id) deleted.add(id);
  }
  return { held, touched, deleted, madeTokens, splitFrom };
}

// ---- the run ----------------------------------------------------------------

const SUBSTRATE = new Set(['sentL', 'wordL']);

function open(user, server) {
  const raw = fixture();
  const text = server === 'text' ? segmentServer(raw) : null;
  let doc = null;
  // A read after a write answers what the page shows: what the ledger
  // checks is the requests, not what a reload brings back.
  const reads = {
    'documents.get': () => structuredClone(doc.raw),
    'projects.get': () => PROJECT,
    'vocabLayers.get': (id) => {
      const { vocabLinks, ...rest } = VOCABULARIES()[id] ?? { id, items: [] };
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

// The requests the fake client recorded.
const requestsOf = (client) => client.requests ?? [];

// The entities of a stored document, as entitiesOf reads a page's.
const storedEntities = (stored) => entitiesOf({ raw: stored, _vocabularies: {} });

async function sweep(name, row, user) {
  resetIds();
  const { doc, client, text } = open(user, row.server);
  const errors = [];
  doc.onError = (message) => errors.push(message);
  const before = entitiesOf(doc);
  const result = await row.run(doc);
  await doc._writes.whenIdle();
  let ops = [];
  let held, touched, deleted, madeTokens, splitFrom;
  if (text) {
    // The text server keeps the document: what it stores is the server.
    const stored = storedEntities(text.stored);
    held = new Map([...stored].map(([id, e]) => [id, e.metadata]));
    touched = new Set(
      [...stored]
        .filter(
          ([id, e]) => JSON.stringify(e.metadata) !== JSON.stringify(before.get(id)?.metadata),
        )
        .map(([id]) => id),
    );
    deleted = new Set([...before.keys()].filter((id) => !stored.has(id)));
    madeTokens = new Set([...stored.keys()].filter((id) => !before.has(id)));
    splitFrom = new Map();
  } else {
    ops = sentOps(requestsOf(client));
    ({ held, touched, deleted, madeTokens, splitFrom } = ledger(before, ops));
  }
  const problems = [];
  if (result === false || errors.length) problems.push(`refused: ${errors.join('; ') || 'false'}`);
  const page = entitiesOf(doc);
  const written = [...touched].filter((id) => !deleted.has(id) && id);
  // Made with no id of the page's (a bulk create the page reads back
  // afterwards): judged on what was sent.
  for (const { method, id, body } of ops) {
    if (method !== 'POST' || (id && id !== 'bulk')) continue;
    for (const e of Array.isArray(body) ? body : [body]) {
      if (e && !e.id && e.metadata) {
        const key = `sent-${written.length}`;
        written.push(key);
        page.set(key, { kind: 'sent', metadata: e.metadata });
        held.set(key, e.metadata);
      }
    }
  }
  for (const id of written) {
    const shown = page.get(id);
    if (!shown) continue; // made and taken again in the same write, or not shown
    if (JSON.stringify(stampOf(shown.metadata)) !== JSON.stringify(stampOf(held.get(id))))
      problems.push(
        `${id}: page ${JSON.stringify(stampOf(shown.metadata))}, server ${JSON.stringify(stampOf(held.get(id)))}`,
      );
  }
  const writes = Array.isArray(row.writes)
    ? row.writes
    : row.writes?.[user === ANN ? 'contributor' : 'verifier'];
  for (const id of writes || []) if (!written.includes(id)) problems.push(`${id}: not written`);
  // A stamp the page changed and the write never sent.
  for (const [id, was] of before) {
    const shown = page.get(id);
    if (!shown || touched.has(id) || deleted.has(id)) continue;
    if (JSON.stringify(stampOf(shown.metadata)) !== JSON.stringify(stampOf(was.metadata)))
      problems.push(
        `${id}: the page shows ${JSON.stringify(stampOf(shown.metadata))}, and nothing was sent`,
      );
  }
  const expect_ = user === ANN ? row.contributor : row.verifier;
  for (const id of written) {
    const shown = page.get(id);
    if (!shown) continue;
    const md = shown.metadata;
    // A word or sentence a person makes carries no mark (the reshape rule).
    if (SUBSTRATE.has(shown.kind) && madeTokens.has(id) && !splitFrom.has(id)) {
      if (Object.keys(provOnly(md)).length)
        problems.push(`${id}: a new ${shown.kind} token is marked`);
      continue;
    }
    const state = provState(md);
    if (
      expect_ === C &&
      !(
        md[PROV.key] === 'contributed' &&
        md[PROV.sourceKey] === `user:${ANN.id}` &&
        !md[PROV.confirmedKey]
      )
    )
      problems.push(`${id}: ${JSON.stringify(stampOf(md))}, not the contributor's`);
    if (expect_ === R && !['human', 'verified'].includes(state))
      problems.push(`${id}: ${JSON.stringify(stampOf(md))} awaits review after a verifier's write`);
    if (expect_ === MACH && state !== 'machine')
      problems.push(`${id}: ${JSON.stringify(stampOf(md))}, not a machine's`);
    if (expect_ === CLEARED && Object.keys(provOnly(md)).length)
      problems.push(`${id}: ${JSON.stringify(stampOf(md))} left marked by a discard`);
    if (
      expect_ === NONE &&
      JSON.stringify(stampOf(md)) !== JSON.stringify(stampOf(before.get(id)?.metadata))
    )
      problems.push(`${id}: stamped ${JSON.stringify(stampOf(md))} by a write that stamps nothing`);
  }
  if ((expect_ === C || expect_ === R || expect_ === MACH) && !written.some((id) => page.has(id)))
    problems.push('wrote no entity');
  return problems;
}

beforeEach(() => resetIds());

describe('the contributor sweep', () => {
  it('has a row for every write of IgtDocument, and none for a write that is gone', () => {
    expect(Object.keys(TABLE).sort()).toEqual([...IgtDocument.WRITES].sort());
  });

  const rows = Object.entries(TABLE).filter(([, row]) => !row.exempt);
  it.each(rows)('%s, as a contributor', async (name, row) => {
    expect(await sweep(name, row, ANN)).toEqual([]);
  });
  it.each(rows)('%s, as a verifier', async (name, row) => {
    expect(await sweep(name, row, VERA)).toEqual([]);
  });
});
