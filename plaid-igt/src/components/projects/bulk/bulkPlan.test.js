import { describe, it, expect } from 'vitest';
import { IgtDocument } from '../../../domain/IgtDocument.js';
import { buildRawDoc, everyTokenId, makeFakeClient } from '../../../domain/test-helpers.js';
import {
  buildReplacer,
  collectRespellRows,
  respellBarred,
  collectLexiconRows,
  chainText,
  respellOps,
  buildChange,
  collectFieldRows,
  countHidden,
  collectOccurrenceRows,
  tallyCandidates,
  analysisLabel,
  groupByDoc,
} from './bulkPlan.js';
import { isValueAllowed, readingTagset } from '../../../domain/tagsets.js';
import { DEFAULT_IGNORED_TOKENS } from '../../../domain/igtConfig.js';
import { RESPELL_IGNORED, RESPELL_MARK, RESPELL_SPACE } from '../../../domain/respell.js';

const docOf = (opts) => new IgtDocument({ raw: buildRawDoc(opts), client: makeFakeClient() });

describe('buildReplacer', () => {
  it('contains: case-insensitive literal, every occurrence, $ stays literal', () => {
    const { apply } = buildReplacer('ka', 'contains', '$c');
    expect(apply('kaKA')).toBe('$c$C');
    expect(apply('dog')).toBeNull();
    expect(apply('')).toBeNull();
  });

  it('exact: whole-value equality only', () => {
    const { apply } = buildReplacer('kat', 'exact', 'cat');
    expect(apply('kat')).toBe('cat');
    expect(apply('kats')).toBeNull();
    expect(apply('Kat')).toBeNull();
  });

  it('regex: pattern verbatim with group references', () => {
    const { apply } = buildReplacer('([aeiou])h', 'regex', '$1:');
    expect(apply('ahbeh')).toBe('a:be:');
    expect(apply('xyz')).toBeNull();
  });

  it('a no-op rewrite is not a match', () => {
    const { apply } = buildReplacer('a', 'contains', 'a');
    expect(apply('banana')).toBeNull();
  });

  it('reports a bad regex instead of throwing', () => {
    const { apply, error } = buildReplacer('(', 'regex', 'x');
    expect(error).toBeTruthy();
    expect(apply('(')).toBeNull();
  });

  it('empty find never matches', () => {
    expect(buildReplacer('', 'contains', 'x').apply('anything')).toBeNull();
  });
});

describe('collectRespellRows / respellOps', () => {
  it('rows carry the token extent and only OWN morpheme forms that change', () => {
    const doc = docOf({
      body: 'kat kaka',
      words: [
        { id: 'w-1', begin: 0, end: 3 },
        { id: 'w-2', begin: 4, end: 8 },
      ],
      morphemes: [
        // w-1: single default morpheme, no own form — follows the baseline
        { id: 'm-1', text: 'text-1', begin: 0, end: 3, precedence: 1, metadata: {} },
        // w-2: split into two own forms
        { id: 'm-2', text: 'text-1', begin: 4, end: 8, precedence: 1, metadata: { form: 'ka' } },
        { id: 'm-3', text: 'text-1', begin: 4, end: 8, precedence: 2, metadata: { form: 'ka' } },
      ],
    });
    const { apply } = buildReplacer('k', 'contains', 'c');
    const rows = collectRespellRows(doc, apply);
    expect(rows.map((r) => [r.id, r.begin, r.end, r.old, r.new])).toEqual([
      ['w-1', 0, 3, 'kat', 'cat'],
      ['w-2', 4, 8, 'kaka', 'caca'],
    ]);
    expect(rows[0].morphemes).toEqual([]);
    expect(rows[0].chain).toBeNull(); // a single derived morpheme IS the word
    expect(rows[1].morphemes).toEqual([
      { id: 'm-2', old: 'ka', new: 'ca', metadata: { form: 'ka' } },
      { id: 'm-3', old: 'ka', new: 'ca', metadata: { form: 'ka' } },
    ]);
    expect(rows[1].chain).toEqual([
      { joiner: '', own: true, old: 'ka', new: 'ca' },
      { joiner: '-', own: true, old: 'ka', new: 'ca' },
    ]);
    expect(chainText(rows[1].chain, true)).toEqual({ old: 'ka-ka', new: 'ca-ca' });
    expect(chainText(rows[1].chain, false)).toEqual({ old: 'ka-ka', new: 'ka-ka' });
    expect(rows[0].textId).toBe('text-1');
    expect(rows[0].docId).toBe('doc-1');
    expect(rows[0].text).toBe('kat kaka');
    expect(rows[0].marks).toEqual([{ begin: 0, end: 3 }]);
  });

  // One word, [spelling, own morpheme forms, find, matchType, replacement].
  it.each([
    // A pattern for the word's start or end matches at each form's too.
    ['kataka', ['kata', 'ka'], '^k', 'regex', 'g', 'gataka', null],
    ['baded', ['bad', 'ed'], 'd$', 'regex', 't', 'badet', null],
    // A change across the boundary, with one form it also matches in.
    ['ngang', ['ngan', 'g'], 'ng', 'contains', 'ŋ', 'ŋaŋ', null],
    // The forms still spell the word, so they follow it.
    ['kataka', ['kata', 'ka'], 'k', 'contains', 'g', 'gataga', ['gata', 'ga']],
    ['kata', ['kata'], '^k', 'regex', 'g', 'gata', ['gata']],
    // A zero morph spells nothing, and a capital is no other spelling.
    ['kataka', ['kata', 'ka', '∅'], '^k', 'regex', 'g', 'gataka', null],
    ['kataka', ['kata', 'ka', '∅'], 'k', 'contains', 'g', 'gataga', ['gata', 'ga', '∅']],
    ['Kataka', ['kata', 'ka'], '^[Kk]', 'regex', 'g', 'gataka', null],
    ['Kataka', ['kata', 'ka'], 'k', 'contains', 'g', 'Gataga', ['gata', 'ga']],
    // Capitals that are all a respelling changes still count.
    ['kataka', ['kata', 'ka'], '^k', 'regex', 'K', 'Kataka', null],
    // Underlying forms never spelled the word: each is respelled as before.
    ['kataga', ['kata', 'ka'], '^k', 'regex', 'g', 'gataga', ['gata', 'ga']],
  ])('%s as %j, %s (%s) to %s', (word, forms, find, matchType, repl, next, after) => {
    const doc = docOf({
      body: word,
      words: [{ id: 'w-1', begin: 0, end: word.length }],
      morphemes: forms.map((form, i) => ({
        id: `m-${i}`,
        text: 'text-1',
        begin: 0,
        end: word.length,
        precedence: i + 1,
        metadata: { form },
      })),
    });
    const [row] = collectRespellRows(doc, buildReplacer(find, matchType, repl).apply);
    expect(row.new).toBe(next);
    expect(!!row.keepsForms).toBe(after === null);
    const changed = (after ?? []).filter((form, i) => form !== forms[i]);
    expect(row.morphemes.map((m) => m.new)).toEqual(changed);
    expect(chainText(row.chain ?? [], true).new).toBe((after ?? forms).join('-'));
  });

  it('ops are whole-token replaces, highest offset first', () => {
    const doc = docOf({ body: 'kat kat' });
    const { apply } = buildReplacer('k', 'contains', 'c');
    const rows = collectRespellRows(doc, apply);
    expect(respellOps(rows)).toEqual([
      { type: 'replace', index: 4, length: 3, value: 'cat' },
      { type: 'replace', index: 0, length: 3, value: 'cat' },
    ]);
  });

  it('an own form the substitution leaves alone still shows in the chain', () => {
    const doc = docOf({
      body: 'kat',
      words: [{ id: 'w-1', begin: 0, end: 3 }],
      morphemes: [
        { id: 'm-1', text: 'text-1', begin: 0, end: 3, precedence: 1, metadata: { form: 'ka' } },
        { id: 'm-2', text: 'text-1', begin: 0, end: 3, precedence: 2, metadata: { form: 't' } },
      ],
    });
    const { apply } = buildReplacer('t', 'exact', 'd');
    // "kat" is not exactly "t", so no word row at all...
    expect(collectRespellRows(doc, apply)).toEqual([]);
    // ...but a contains match rewrites the word and only the morpheme that has a t.
    const rows = collectRespellRows(doc, buildReplacer('t', 'contains', 'd').apply);
    expect(rows[0].morphemes).toEqual([{ id: 'm-2', old: 't', new: 'd', metadata: { form: 't' } }]);
    expect(chainText(rows[0].chain, true)).toEqual({ old: 'ka-t', new: 'ka-d' });
  });

  it('bars a spelling the grid refuses: a space, a leading mark, an ignored token (H5-1)', () => {
    const raw = buildRawDoc({
      body: 'ka bo KALA',
      words: [
        { id: 'w-1', begin: 0, end: 2 },
        { id: 'w-2', begin: 3, end: 5 },
        { id: 'w-3', begin: 6, end: 10 },
      ],
    });
    raw.textLayers[0].tokenLayers.find((l) => l.id === 'wordL').config.plaid.ignoredTokens =
      DEFAULT_IGNORED_TOKENS;
    const doc = new IgtDocument({ raw, client: makeFakeClient() });
    const row = (find, repl) =>
      collectRespellRows(doc, buildReplacer(find, 'exact', repl).apply)[0];
    const space = row('bo', 'b o');
    expect(space).toMatchObject({ invalid: 'refused', refusal: RESPELL_SPACE });
    expect(respellBarred(space, false)).toBe(true);
    const mark = row('KALA', '\u0300KALA');
    expect(mark).toMatchObject({ invalid: 'refused', refusal: RESPELL_MARK });
    expect(respellBarred(mark, true)).toBe(true);
    expect(row('ka', '\u2014')).toMatchObject({ invalid: 'refused', refusal: RESPELL_IGNORED });
    // An empty word keeps its own reason, and a good spelling is not barred.
    expect(row('ka', '')).toMatchObject({ invalid: 'empty' });
    const good = row('ka', 'kà');
    expect(good.invalid).toBeUndefined();
    expect(respellBarred(good, true)).toBe(false);
  });

  it('words that do not change produce no row', () => {
    const doc = docOf({ body: 'the cat' });
    const { apply } = buildReplacer('k', 'contains', 'c');
    expect(collectRespellRows(doc, apply)).toEqual([]);
  });

  it('lexicon rows come from every vocabulary', () => {
    const vocabs = {
      v1: {
        id: 'v1',
        name: 'Lex',
        items: [
          { id: 'i1', form: 'kat' },
          { id: 'i2', form: 'dog' },
        ],
      },
      v2: { id: 'v2', name: 'Other', items: [{ id: 'i3', form: 'kaka' }] },
    };
    const { apply } = buildReplacer('k', 'contains', 'c');
    expect(collectLexiconRows(vocabs, apply)).toEqual([
      { id: 'i1', kind: 'lexicon', vocabId: 'v1', vocabName: 'Lex', old: 'kat', new: 'cat' },
      { id: 'i3', kind: 'lexicon', vocabId: 'v2', vocabName: 'Other', old: 'kaka', new: 'caca' },
    ]);
  });

  it('respells an entry to the form it stores, without markers, the type they name only for an untyped entry (R27, R38)', () => {
    const vocabs = {
      v1: {
        id: 'v1',
        name: 'Lex',
        items: [
          { id: 'i1', form: 's', metadata: { morphType: 'stem' } },
          { id: 'i2', form: 's', metadata: {} },
        ],
      },
    };
    const { apply } = buildReplacer('^s$', 'regex', '-s');
    // The stem reads as it is stored, so it is no row.
    expect(collectLexiconRows(vocabs, apply)).toEqual([
      {
        id: 'i2',
        kind: 'lexicon',
        vocabId: 'v1',
        vocabName: 'Lex',
        old: 's',
        new: 's',
        morphType: 'suffix',
      },
    ]);
  });

  it('writes an entry with no outer spaces, and none that reads as it is stored', () => {
    const vocabs = {
      v1: {
        id: 'v1',
        name: 'Lex',
        items: [
          { id: 'i1', form: 'la casa' },
          { id: 'i2', form: 'casa' },
        ],
      },
    };
    const formsAfter = (find, matchType, repl) =>
      collectLexiconRows(vocabs, buildReplacer(find, matchType, repl).apply).map((r) => [
        r.id,
        r.new,
      ]);
    expect(formsAfter('^la', 'regex', '')).toEqual([['i1', 'casa']]);
    expect(formsAfter('casa', 'exact', 'kasa ')).toEqual([['i2', 'kasa']]);
    expect(formsAfter('casa', 'exact', 'casa ')).toEqual([]);
  });

  // Renaming an entry needs a maintainer of its vocabulary's project. The
  // entries of a vocabulary the person may not rename in (here, one another
  // project lends) are still listed, locked, and never sent.
  it('locks the rows of a vocabulary the person cannot rename entries in', () => {
    const vocabs = {
      v1: { id: 'v1', name: 'Lex', project: 'p1', items: [{ id: 'i1', form: 'kat' }] },
      v2: { id: 'v2', name: 'Other', project: 'p2', items: [{ id: 'i3', form: 'kaka' }] },
    };
    const { apply } = buildReplacer('k', 'contains', 'c');
    const rows = collectLexiconRows(vocabs, apply, (v) => v.project === 'p1');
    expect(rows.map((r) => [r.id, !!r.locked])).toEqual([
      ['i1', false],
      ['i3', true],
    ]);
  });
});

// A replace of every value the pattern can have found.
const fieldRows = (doc, target, apply) =>
  collectFieldRows(doc, target, { action: 'replace', apply }, everyTokenId(doc));

describe('collectFieldRows, a field renamed since the page opened', () => {
  it('reads the values under the name it has now', () => {
    const raw = buildRawDoc({ body: 'the cat' });
    const layer = raw.textLayers[0].tokenLayers[1].spanLayers[0];
    layer.spans = [{ id: 'sp-1', tokens: ['w-1'], value: 'DET' }];
    const was = { kind: 'span', scope: 'word', field: layer.name, layerId: layer.id };
    layer.name = 'POS (UD)';
    const doc = new IgtDocument({ raw, client: makeFakeClient() });
    const rows = collectFieldRows(
      doc,
      was,
      buildChange({ action: 'set', value: 'D' }),
      new Set(['w-1']),
    );
    expect(rows.map((r) => [r.kind, r.id, r.old, r.new])).toEqual([['span', 'sp-1', 'DET', 'D']]);
  });
});

describe('collectFieldRows', () => {
  const raw = buildRawDoc({ body: 'the cat' });
  raw.textLayers[0].tokenLayers[1].spanLayers[0].spans = [
    { id: 'sp-1', tokens: ['w-1'], value: 'DET' },
    { id: 'sp-2', tokens: ['w-2'], value: 'NOUN' },
  ];
  raw.textLayers[0].tokenLayers[2].spanLayers[0].spans = [
    { id: 'sp-3', tokens: ['m-2'], value: 'cat.NOUN' },
  ];
  raw.textLayers[0].tokenLayers[0].spanLayers[0].spans = [
    { id: 'sp-4', tokens: ['s-1'], value: 'The cat.' },
  ];
  raw.textLayers[0].tokenLayers[2].tokens[1].metadata = { form: 'cat' };
  const doc = new IgtDocument({ raw, client: makeFakeClient() });

  it('word-scoped spans', () => {
    const { apply } = buildReplacer('NOUN', 'exact', 'N');
    const rows = fieldRows(doc, { kind: 'span', scope: 'word', field: 'POS' }, apply);
    expect(rows.map((r) => [r.id, r.old, r.new, r.word])).toEqual([['sp-2', 'NOUN', 'N', 'cat']]);
    expect(rows[0].marks).toEqual([{ begin: 4, end: 7 }]);
  });

  it('morpheme-scoped spans', () => {
    const { apply } = buildReplacer('NOUN', 'contains', 'N');
    const rows = fieldRows(doc, { kind: 'span', scope: 'morpheme', field: 'Gloss' }, apply);
    expect(rows.map((r) => [r.id, r.old, r.new, r.word, r.morpheme])).toEqual([
      ['sp-3', 'cat.NOUN', 'cat.N', 'cat', 'cat'],
    ]);
  });

  it('sentence-scoped spans have no token marks', () => {
    const { apply } = buildReplacer('cat', 'contains', 'dog');
    const rows = fieldRows(doc, { kind: 'span', scope: 'sentence', field: 'Translation' }, apply);
    expect(rows.map((r) => [r.id, r.old, r.new])).toEqual([['sp-4', 'The cat.', 'The dog.']]);
    expect(rows[0].marks).toEqual([]);
  });

  // H5-3: Search finds a stored morpheme with no form of its own by its
  // word's spelling, so the preview lists it too, barred: its spelling is the
  // word's and changes through Respell words.
  it('morpheme forms: own forms are written, one spelled as its word is listed and barred', () => {
    const { apply } = buildReplacer('t', 'contains', 'd');
    const rows = fieldRows(doc, { kind: 'morpheme' }, apply);
    // m-1 (under "the") has no own form: it shows its word's spelling.
    expect(rows.map((r) => [r.id, r.kind, r.old, r.new, r.invalid ?? null])).toEqual([
      ['m-1', 'morphForm', 'the', 'dhe', 'formless'],
      ['m-2', 'morphForm', 'cat', 'cad', null],
    ]);
  });

  it('morpheme forms: a word nobody segmented has no morpheme to list', () => {
    const raw = buildRawDoc({ body: 'the' });
    raw.textLayers[0].tokenLayers[2].tokens = [];
    const bare = new IgtDocument({ raw, client: makeFakeClient() });
    expect(bare.sentences[0].tokens[0].morphemes.map((m) => !!m.virtual)).toEqual([true]);
    const { apply } = buildReplacer('t', 'contains', 'd');
    expect(fieldRows(bare, { kind: 'morpheme' }, apply)).toEqual([]);
  });
});

describe('collectFieldRows: only the matches, set and clear', () => {
  const raw = buildRawDoc({ body: 'the cat' });
  const [sentL, wordL, morphL] = raw.textLayers[0].tokenLayers;
  wordL.spanLayers[0].spans = [{ id: 'sp-1', tokens: ['w-1'], value: 'DET' }];
  morphL.spanLayers[0].spans = [
    { id: 'sp-2', tokens: ['m-1'], value: 'the' },
    { id: 'sp-3', tokens: ['m-2'], value: 'the' },
  ];
  morphL.tokens[1].metadata = { form: 'cat' };
  const doc = new IgtDocument({ raw, client: makeFakeClient() });
  const POS = { kind: 'span', scope: 'word', field: 'POS', layerId: wordL.spanLayers[0].id };
  const GLOSS = {
    kind: 'span',
    scope: 'morpheme',
    field: 'Gloss',
    layerId: morphL.spanLayers[0].id,
  };
  const rows = (target, change, ids) =>
    collectFieldRows(doc, target, buildChange(change), new Set(ids)).map((r) => [
      r.id,
      r.kind,
      r.old,
      r.new,
      r.invalid ?? null,
    ]);

  it('changes nothing the pattern did not match, whatever its value', () => {
    const change = { action: 'replace', find: 'the', matchType: 'exact', repl: 'DEF' };
    expect(rows(GLOSS, change, ['m-2'])).toEqual([['sp-3', 'span', 'the', 'DEF', null]]);
    expect(rows(GLOSS, change, [])).toEqual([]);
  });

  it('sets a value over the one held, and on a word that has none', () => {
    const change = { action: 'set', value: 'N' };
    expect(rows(POS, change, ['w-1', 'w-2'])).toEqual([
      ['sp-1', 'span', 'DET', 'N', null],
      ['w-2', 'create', '', 'N', null],
    ]);
    const created = collectFieldRows(doc, POS, buildChange(change), new Set(['w-2']))[0];
    expect(created).toMatchObject({ layerId: POS.layerId, word: 'cat' });
  });

  it('leaves out a value that is already the one set', () => {
    expect(rows(POS, { action: 'set', value: 'DET' }, ['w-1'])).toEqual([]);
  });

  it('sets nothing where the new value is blank', () => {
    expect(rows(POS, { action: 'set', value: '  ' }, ['w-1', 'w-2'])).toEqual([]);
  });

  it('clears a value, and does nothing where there is none', () => {
    expect(rows(POS, { action: 'clear' }, ['w-1', 'w-2'])).toEqual([
      ['sp-1', 'span', 'DET', '', null],
    ]);
  });

  it('gives a morpheme with no form of its own the form set, as typing one does', () => {
    expect(rows({ kind: 'morpheme' }, { action: 'set', value: 'ka' }, ['m-1', 'm-2'])).toEqual([
      ['m-1', 'morphForm', 'the', 'ka', null],
      ['m-2', 'morphForm', 'cat', 'ka', null],
    ]);
  });

  it('counts the matches the document does not show', () => {
    expect(countHidden(doc, new Set(['w-1', 'gone']))).toBe(1);
    expect(sentL.tokens).toHaveLength(1);
  });
});

describe('collectFieldRows: how a new gloss is read', () => {
  const raw = buildRawDoc({
    body: 'kat',
    words: [{ id: 'w-1', begin: 0, end: 3 }],
    morphemes: [
      {
        id: 'm-1',
        text: 'text-1',
        begin: 0,
        end: 3,
        precedence: 1,
        metadata: { form: 'ka', morphType: 'stem' },
      },
      {
        id: 'm-2',
        text: 'text-1',
        begin: 0,
        end: 3,
        precedence: 2,
        metadata: { form: 't', morphType: 'suffix' },
      },
    ],
  });
  raw.textLayers[0].tokenLayers[2].spanLayers[0].spans = [
    { id: 'sp-1', tokens: ['m-1'], value: 'pass.PST' },
    { id: 'sp-2', tokens: ['m-2'], value: 'sbj:3.PFV' },
  ];
  const doc = new IgtDocument({ raw, client: makeFakeClient() });

  it("reads a suffix's new gloss as an affix's, so a mixed tagset holds it to the list", () => {
    const { apply } = buildReplacer('PFV', 'contains', 'pfv');
    const rows = fieldRows(doc, { kind: 'span', scope: 'morpheme', field: 'Gloss' }, apply);
    expect(rows.map((r) => [r.id, r.new, r.reading])).toEqual([
      ['sp-2', 'sbj:3.pfv', { bound: true, beside: [] }],
    ]);
    const mixed = { delimiters: '.:', mode: 'mixed', values: [{ value: '3' }] };
    expect(isValueAllowed(rows[0].new, readingTagset(mixed, rows[0].reading))).toBe(false);
  });

  it("reads a stem's new gloss with the word's other stems as the replace leaves them", () => {
    const { apply } = buildReplacer('pass.PST', 'exact', 'top.PL');
    const rows = fieldRows(doc, { kind: 'span', scope: 'morpheme', field: 'Gloss' }, apply);
    expect(rows.map((r) => [r.id, r.reading])).toEqual([['sp-1', { bound: false, beside: [] }]]);
  });
});

describe('collectOccurrenceRows / tallyCandidates / analysisLabel', () => {
  const raw = buildRawDoc({
    body: 'kat kat kat',
    words: [
      { id: 'w-1', begin: 0, end: 3 },
      { id: 'w-2', begin: 4, end: 7 },
      { id: 'w-3', begin: 8, end: 11 },
    ],
    morphemes: [
      { id: 'm-1', text: 'text-1', begin: 0, end: 3, precedence: 1, metadata: {} },
      { id: 'm-2', text: 'text-1', begin: 4, end: 7, precedence: 1, metadata: { form: 'ka' } },
      { id: 'm-3', text: 'text-1', begin: 4, end: 7, precedence: 2, metadata: { form: 't' } },
      { id: 'm-4', text: 'text-1', begin: 8, end: 11, precedence: 1, metadata: { form: 'ka' } },
      { id: 'm-5', text: 'text-1', begin: 8, end: 11, precedence: 2, metadata: { form: 't' } },
    ],
  });
  raw.textLayers[0].tokenLayers[2].spanLayers[0].spans = [
    { id: 'g-2', tokens: ['m-2'], value: 'cat' },
    { id: 'g-3', tokens: ['m-3'], value: 'PL' },
    { id: 'g-4', tokens: ['m-4'], value: 'cat' },
    { id: 'g-5', tokens: ['m-5'], value: 'PL' },
  ];
  raw.textLayers[0].tokenLayers[1].spanLayers[0].spans = [
    { id: 'p-3', tokens: ['w-3'], value: 'N' },
  ];
  const doc = new IgtDocument({ raw, client: makeFakeClient() });

  it('one row per exact occurrence, with the current analysis', () => {
    const rows = collectOccurrenceRows(doc, 'kat');
    expect(rows.map((r) => r.id)).toEqual(['w-1', 'w-2', 'w-3']);
    expect(rows[0].analysis).toBeNull();
    expect(rows[0].signature).toBeNull();
    expect(rows[1].analysis.morphemes.map((m) => m.form)).toEqual(['ka', 't']);
    // w-3 differs from w-2 only by its word-level POS
    expect(rows[1].signature).not.toBe(rows[2].signature);
  });

  it('finds a form however its accents are encoded, as the search does', () => {
    const accented = new IgtDocument({
      raw: buildRawDoc({
        body: 'ka\u0301t k\u00e1t',
        words: [
          { id: 'w-1', begin: 0, end: 4 },
          { id: 'w-2', begin: 5, end: 8 },
        ],
      }),
      client: makeFakeClient(),
    });
    expect(collectOccurrenceRows(accented, 'k\u00e1t').map((r) => r.id)).toEqual(['w-1', 'w-2']);
    expect(collectOccurrenceRows(accented, 'ka\u0301t').map((r) => r.id)).toEqual(['w-1', 'w-2']);
  });

  it('candidates are the distinct analyses, most common first', () => {
    const rows = collectOccurrenceRows(doc, 'kat');
    const c = tallyCandidates(rows);
    expect(c.length).toBe(2);
    expect(c.every((x) => x.count === 1)).toBe(true);
    expect(analysisLabel(c[0].analysis)).toBe('ka-t · Gloss: cat-PL');
    expect(analysisLabel(rows[2].analysis)).toBe('ka-t · Gloss: cat-PL · POS: N');
    expect(analysisLabel(null)).toBe('(unanalyzed)');
  });

  it('labels name linked entries by form', () => {
    const a = {
      word: { vocabItemId: null, fields: {} },
      morphemes: [{ form: 'ka', morphType: null, vocabItemId: 'i1', fields: {} }],
    };
    expect(analysisLabel(a, new Map([['i1', 'ka₂']]))).toBe('ka · links: ka₂');
  });
});

describe('groupByDoc', () => {
  it('keeps first-seen document order and sorts rows by sentence, then offset', () => {
    const rows = [
      { id: 'a', docId: 'd2', docName: 'Two', sentenceIndex: 1, hitBegin: 5 },
      { id: 'b', docId: 'd1', docName: 'One', sentenceIndex: 0, hitBegin: 9 },
      { id: 'c', docId: 'd2', docName: 'Two', sentenceIndex: 0, hitBegin: 0 },
      { id: 'd', docId: 'd1', docName: 'One', sentenceIndex: 0, hitBegin: 2 },
    ];
    expect(groupByDoc(rows).map((g) => [g.docName, g.rows.map((r) => r.id)])).toEqual([
      ['Two', ['c', 'a']],
      ['One', ['d', 'b']],
    ]);
  });
});
