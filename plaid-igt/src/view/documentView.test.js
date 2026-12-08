// The view's contract: the orders it states, that it changes nothing it is
// handed and answers the same twice, and that the editor's IgtDocument reads
// every document the same way (the one reading, kept one by this test).

import { describe, expect, it } from 'vitest';
import { documentView, foldDocumentLinks, withoutLinks } from './documentView.js';
import { buildRawDoc, makeIgtDoc } from '../domain/test-helpers.js';
import {
  makeNativeProject,
  makeNativeRaw,
  makeOtherAppProject,
  makeOtherAppRaw,
  makeMultilingualVocab,
} from '../export/testFixtures.js';

const deepFreeze = (v) => {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
};

// What can be compared of a tree: everything but its one function.
const comparable = (view) => {
  const { findSentenceForToken: _find, ...rest } = view;
  return JSON.parse(JSON.stringify(rest, (k, v) => (v instanceof Map ? [...v.entries()] : v)));
};

const project = { id: 'proj-1', vocabs: [], config: { plaid: {} } };

describe('documentView: orders', () => {
  it('lists sentences by begin, ties in the read order', () => {
    const raw = buildRawDoc({
      body: 'aa bb cc',
      words: [
        { id: 'w-1', begin: 0, end: 2 },
        { id: 'w-2', begin: 3, end: 5 },
        { id: 'w-3', begin: 6, end: 8 },
      ],
      sentences: [
        { id: 's-b', begin: 3, end: 8 },
        { id: 's-a', begin: 0, end: 3 },
      ],
    });
    raw.textLayers[0].tokenLayers[0].tokens.push({ id: 's-0', begin: 3, end: 3 });
    const view = documentView({ raw, project });
    expect(view.sentences.map((s) => s.id)).toEqual(['s-a', 's-b', 's-0']);
    expect(view.sortedSentences.map((s) => s.id)).toEqual(['s-a', 's-b', 's-0']);
    expect(view.sortedSentences.map((s) => s.tokens.map((t) => t.id))).toEqual([
      ['w-1'],
      ['w-2', 'w-3'],
      [],
    ]);
  });

  it('lists a sentence’s words by begin whatever order the read gives them', () => {
    const raw = buildRawDoc({
      body: 'aa bb cc',
      words: [
        { id: 'w-3', begin: 6, end: 8 },
        { id: 'w-1', begin: 0, end: 2 },
        { id: 'w-2', begin: 3, end: 5 },
      ],
    });
    const view = documentView({ raw, project });
    expect(view.sortedSentences[0].tokens.map((t) => t.id)).toEqual(['w-1', 'w-2', 'w-3']);
  });

  it('lists a word’s morphemes by precedence, then id, those with none last, and derives one for a word with none', () => {
    const raw = buildRawDoc({
      body: 'abcd ef',
      words: [
        { id: 'w-1', begin: 0, end: 4 },
        { id: 'w-2', begin: 5, end: 7 },
      ],
      morphemes: [
        { id: 'm-d', begin: 0, end: 4, precedence: null, metadata: {} },
        { id: 'm-c', begin: 0, end: 4, precedence: null, metadata: {} },
        { id: 'm-b', begin: 0, end: 4, precedence: 2, metadata: {} },
        { id: 'm-a', begin: 0, end: 4, precedence: 2, metadata: {} },
        { id: 'm-z', begin: 0, end: 4, precedence: 1, metadata: {} },
        // Not the extent of any word: no word's morpheme.
        { id: 'm-x', begin: 0, end: 2, precedence: 1, metadata: {} },
      ],
    });
    const view = documentView({ raw, project });
    const [w1, w2] = view.sortedSentences[0].tokens;
    expect(w1.morphemes.map((m) => [m.id, m.precedence])).toEqual([
      ['m-z', 1],
      ['m-a', 2],
      ['m-b', 2],
      ['m-c', 3],
      ['m-d', 4],
    ]);
    // The second word has no stored morpheme: it reads as one virtual
    // morpheme over the whole word (virtualMorpheme.js), never stored.
    expect(w2.morphemes).toHaveLength(1);
    expect(w2.morphemes[0]).toMatchObject({ virtual: true, begin: 5, end: 7, precedence: 1 });
  });

  it('reads a token the ignore rule excludes as no word', () => {
    const raw = buildRawDoc({
      body: 'aa , bb',
      words: [
        { id: 'w-1', begin: 0, end: 2 },
        { id: 'w-p', begin: 3, end: 4 },
        { id: 'w-2', begin: 5, end: 7 },
      ],
    });
    raw.textLayers[0].tokenLayers[1].config.plaid.ignoredTokens = { type: 'unicodePunctuation' };
    const view = documentView({ raw, project });
    expect(view.sortedSentences[0].tokens.map((t) => t.id)).toEqual(['w-1', 'w-2']);
  });

  it('lists alignment segments by begin, ties in read order', () => {
    const raw = buildRawDoc({
      alignmentTokens: [
        { id: 'a-3', begin: 4, end: 7, metadata: { timeBegin: 2, timeEnd: 3 } },
        { id: 'a-1', begin: 0, end: 3, metadata: { timeBegin: 0, timeEnd: 1 } },
        { id: 'a-2', begin: 0, end: 3, metadata: { timeBegin: 1, timeEnd: 2 } },
      ],
    });
    const view = documentView({ raw, project });
    expect(view.alignmentTokens.map((a) => a.id)).toEqual(['a-1', 'a-2', 'a-3']);
  });

  it('takes a field’s value from the first span over the token in read order', () => {
    const raw = buildRawDoc({ wordFields: ['POS'] });
    const posLayer = raw.textLayers[0].tokenLayers[1].spanLayers[0];
    posLayer.spans = [
      { id: 'sp-2', tokens: ['w-1'], value: 'second' },
      { id: 'sp-1', tokens: ['w-1'], value: 'first' },
    ];
    const view = documentView({ raw, project });
    expect(view.sortedSentences[0].tokens[0].annotations.POS.value).toBe('second');
  });

  it('folds the document’s links into the vocabularies handed in, then the ones it alone names, each link once', () => {
    const raw = buildRawDoc({
      wordVocabs: [
        {
          id: 'v-b',
          name: 'B',
          vocabLinks: [
            { id: 'l-1', tokens: ['w-1'], vocabItem: { id: 'i-1', form: 'the' } },
            { id: 'l-2', tokens: ['w-2'], vocabItem: { id: 'i-2', form: 'cat' } },
          ],
        },
      ],
      morphVocabs: [
        {
          id: 'v-b',
          name: 'B',
          vocabLinks: [{ id: 'l-1', tokens: ['w-1'], vocabItem: { id: 'i-1', form: 'the' } }],
        },
      ],
    });
    const vocabularies = { 'v-a': { id: 'v-a', name: 'A', items: [], vocabLinks: ['stale'] } };
    const view = documentView({ raw, project, vocabularies });
    expect(Object.keys(view.vocabularies)).toEqual(['v-a', 'v-b']);
    expect(view.vocabularies['v-a'].vocabLinks).toEqual([]);
    expect(view.vocabularies['v-b'].vocabLinks.map((l) => l.id)).toEqual(['l-1', 'l-2']);
  });
});

describe('documentView: purity', () => {
  const cases = {
    'a built document': () => ({ raw: buildRawDoc(), project }),
    'the archive fixture': () => ({
      raw: makeNativeRaw(),
      project: makeNativeProject(),
      vocabularies: { [makeMultilingualVocab().id]: makeMultilingualVocab() },
    }),
    'another app’s layers': () => ({ raw: makeOtherAppRaw(), project: makeOtherAppProject() }),
    'links between sentences': () => ({
      raw: buildRawDoc({
        body: 'a. b. c.',
        sentences: [
          { id: 's-1', begin: 0, end: 3 },
          { id: 's-2', begin: 3, end: 6 },
          { id: 's-3', begin: 6, end: 8 },
        ],
        words: [
          { id: 'w-1', begin: 0, end: 1 },
          { id: 'w-2', begin: 3, end: 4 },
          { id: 'w-3', begin: 6, end: 7 },
        ],
        links: {
          ends: [
            { id: 'e-3', sentence: 's-3' },
            { id: 'e-1', sentence: 's-1' },
          ],
          relations: [{ id: 'r-1', source: 'e-3', target: 'e-1', value: 'paraphrase of' }],
        },
      }),
      project,
    }),
  };
  it.each(Object.keys(cases))(
    'changes nothing it is handed, and answers the same twice: %s',
    (name) => {
      const input = deepFreeze(cases[name]());
      const a = documentView(input);
      const b = documentView(input);
      expect(comparable(a)).toEqual(comparable(b));
      expect(comparable(a)).toEqual(comparable(documentView(cases[name]())));
    },
  );

  it('folds links into the object it is handed only through foldDocumentLinks', () => {
    const raw = buildRawDoc({
      wordVocabs: [{ id: 'v', name: 'V', vocabLinks: [{ id: 'l', tokens: ['w-1'] }] }],
    });
    const handed = { v: { id: 'v', name: 'V', items: [] } };
    documentView({ raw, project, vocabularies: handed });
    expect(handed.v.vocabLinks).toBeUndefined();
    const copy = withoutLinks(handed);
    expect(foldDocumentLinks(raw, copy)).toBe(copy);
    expect(copy.v.vocabLinks.map((l) => l.id)).toEqual(['l']);
  });
});

// The editor reads a document through the view's functions (IgtDocument's read
// API). Each read the exporters make is compared here on every fixture, so a
// change to one reading that the other does not share fails.
describe('IgtDocument reads as the view does', () => {
  const cases = {
    'a built document': () => ({
      raw: buildRawDoc({
        alignmentTokens: [
          { id: 'a-1', begin: 0, end: 3, metadata: { timeBegin: 0, timeEnd: 1, speaker: 'B' } },
        ],
        metadata: { plaid: { textDirection: 'rtl' } },
      }),
      project: { ...project, config: { igt: { speakers: ['A'] } } },
    }),
    'the archive fixture': () => ({
      raw: makeNativeRaw(),
      project: makeNativeProject(),
      vocabularies: { [makeMultilingualVocab().id]: makeMultilingualVocab() },
    }),
    'another app’s layers': () => ({ raw: makeOtherAppRaw(), project: makeOtherAppProject() }),
    'links between sentences': () => ({
      raw: buildRawDoc({
        body: 'a. b. c.',
        sentences: [
          { id: 's-1', begin: 0, end: 3 },
          { id: 's-2', begin: 3, end: 6 },
          { id: 's-3', begin: 6, end: 8 },
        ],
        words: [
          { id: 'w-1', begin: 0, end: 1 },
          { id: 'w-2', begin: 3, end: 4 },
          { id: 'w-3', begin: 6, end: 7 },
        ],
        links: {
          ends: [
            { id: 'e-3', sentence: 's-3' },
            { id: 'e-1', sentence: 's-1' },
          ],
          relations: [{ id: 'r-1', source: 'e-3', target: 'e-1', value: 'paraphrase of' }],
        },
      }),
      project,
    }),
  };
  it.each(Object.keys(cases))('%s', (name) => {
    const view = documentView(cases[name]());
    const { raw, project: p, vocabularies } = cases[name]();
    const doc = makeIgtDoc({ raw, project: p, vocabularies: withoutLinks(vocabularies || {}) });
    const asData = (v) =>
      JSON.parse(JSON.stringify(v, (k, x) => (x instanceof Map ? [...x.entries()] : x)));
    for (const key of [
      'id',
      'name',
      'layerInfo',
      'document',
      'body',
      'storedMetadata',
      'textDirection',
      'sentences',
      'sortedSentences',
      'tokenLookup',
      'sentenceLookup',
      'tokenPositionMaps',
      'sentenceIndexLookup',
      'alignmentTokens',
      'knownSpeakers',
      'sentenceLinks',
      'vocabularies',
    ]) {
      expect(asData(view[key]), key).toEqual(asData(doc[key]));
    }
    if (name === 'links between sentences') {
      expect(view.sentenceLinks).toEqual([
        { id: 'r-1', source: 's-3', target: 's-1', label: 'paraphrase of', metadata: null },
      ]);
    }
    for (const s of view.sortedSentences) {
      for (const tok of s.tokens) {
        expect(view.findSentenceForToken(tok)?.id).toBe(doc.findSentenceForToken(tok)?.id);
      }
    }
  });
});
