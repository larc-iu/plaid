// The annotation grid keeps the rows it last drew wherever a new reading of
// the document says the same thing (`shareRows`), so an edit draws again only
// the sentence it changed. Run with `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { sameData } from '../src/utils/sameData.js';
import { shareRows } from '../src/domain/sentenceRows.js';

test('sameData compares plain data by its contents', () => {
  assert.equal(sameData({ a: [1, { b: 'x' }] }, { a: [1, { b: 'x' }] }), true);
  assert.equal(sameData({ a: [1, { b: 'x' }] }, { a: [1, { b: 'y' }] }), false);
  assert.equal(sameData({ a: 1 }, { a: 1, b: undefined }), false);
  assert.equal(sameData({ a: undefined }, { b: undefined }), false);
  assert.equal(sameData([1, 2], [1, 2, 3]), false);
  assert.equal(sameData(null, {}), false);
  assert.equal(sameData(new Map([['k', [1]]]), new Map([['k', [1]]])), true);
  assert.equal(sameData(new Map([['k', [1]]]), new Map([['k', [2]]])), false);
  const f = () => {};
  assert.equal(sameData({ f }, { f }), true);
  assert.equal(sameData({ f }, { f: () => {} }), false, 'a function is the same only as itself');
});

const entry = (id, lemma) => ({
  token: { id, begin: 0, end: 1 },
  lemma: { id: `l-${id}`, value: lemma, metadata: {} },
  feats: [],
});
const row = (id, tokens, relations = []) => ({
  id,
  text: 't',
  tokens,
  relations,
  lemmaSpans: [],
});

test('a row nothing changed in is the row drawn before', () => {
  const prev = [row('s1', [entry('a', 'x')]), row('s2', [entry('b', 'y'), entry('c', 'z')])];
  const next = [row('s1', [entry('a', 'x')]), row('s2', [entry('b', 'y'), entry('c', 'w')])];
  const out = shareRows(prev, next);
  assert.notEqual(out, prev);
  assert.equal(out[0], prev[0]);
  assert.notEqual(out[1], prev[1]);
  assert.deepEqual(out, next);
  // In the row that changed, the word that did not is kept.
  assert.equal(out[1].tokens[0], prev[1].tokens[0]);
  assert.equal(out[1].tokens[1], next[1].tokens[1]);
});

test('an edit to a relation keeps the list of words', () => {
  const prev = [row('s1', [entry('a', 'x')], [{ id: 'r', value: 'nsubj' }])];
  const next = [row('s1', [entry('a', 'x')], [{ id: 'r', value: 'obj' }])];
  const out = shareRows(prev, next);
  assert.equal(out[0].tokens, prev[0].tokens);
  assert.equal(out[0].relations, next[0].relations);
  assert.equal(out[0].lemmaSpans, prev[0].lemmaSpans);
});

test('nothing changed answers the rows drawn before', () => {
  const prev = [row('s1', [entry('a', 'x')])];
  assert.equal(shareRows(prev, [row('s1', [entry('a', 'x')])]), prev);
});

test('a sentence added or taken away is a new list, and the others are kept', () => {
  const prev = [row('s1', [entry('a', 'x')]), row('s2', [entry('b', 'y')])];
  const added = shareRows(prev, [
    row('s0', [entry('z', 'q')]),
    row('s1', [entry('a', 'x')]),
    row('s2', [entry('b', 'y')]),
  ]);
  assert.equal(added.length, 3);
  assert.equal(added[1], prev[0]);
  assert.equal(added[2], prev[1]);
  const removed = shareRows(prev, [row('s2', [entry('b', 'y')])]);
  assert.deepEqual(removed, [prev[1]]);
  assert.equal(removed[0], prev[1]);
});
