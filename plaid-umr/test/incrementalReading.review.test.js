// Review of the incremental reading (REV-UMRINCR): each input of a kept
// result that the random edits of incrementalReading.property.test.js do not
// change alone, changed alone here, and the reading held to a fresh one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseUmrFile } from '../src/domain/format/umrFile.js';
import { planImport } from '../src/domain/umrImport.js';
import { UmrDocument } from '../src/domain/UmrDocument.js';
import { buildDocumentGraph, graphKeeper, toUmrSentences } from '../src/domain/sentenceGraph.js';
import { validateDocument } from '../src/domain/format/validate.js';
import { getUmrLayerInfo } from '../src/utils/umrLayerUtils.js';
import { rawFromPlan } from './rawFromPlan.js';
import { layersOf } from './igtEdits.js';

const WORDS = 'Lindsay left in order to eat lunch .';
const block = (n, graph, alignment) => `${'#'.repeat(80)}
# :: snt${n}\t${WORDS}
Index: 1 2 3 4 5 6 7 8
Words: ${WORDS}

# sentence level graph:
${graph}

# alignment:
${alignment}

# document level annotation:


`;
const TWO =
  block(1, '(s1l / leave-02 :ARG0 (s1p / person))', 's1l: 2-2\ns1p: 1-1') +
  block(2, '(s2l / leave-02 :ARG0 (s2p / person))', 's2l: 2-2\ns2p: 1-1');

const load = (text) =>
  new UmrDocument({ raw: rawFromPlan(planImport(parseUmrFile(text).sentences, [])) });
const fresh = (doc) => new UmrDocument({ raw: structuredClone(doc.raw), project: doc.project });
const json = (x) => JSON.stringify(x, (_, v) => (v instanceof Map ? [...v] : v));

// A node of sentence 1 anchored on the space between its first two words and
// on the first word of sentence 2 is aligned (a word is under it) for that
// word alone. Sentence 2's word deleted, nothing of sentence 1 changed, yet
// the node is aligned to nothing now: whether it is aligned is read from
// another sentence's words.
test('a node of a kept sentence aligned by a word of another sentence reads unaligned when that word goes', () => {
  const doc = load(TWO);
  const [s1, s2] = doc.graph.sentences;
  const gap = { begin: s1.words[0].end, end: s1.words[1].begin };
  const word = s2.words[0];
  doc._applyRawPatch((raw) => {
    const L = layersOf(raw);
    L.nodes.tokens.push({ id: 'pa', ...gap }, { id: 'pb', begin: word.begin, end: word.end });
    L.concepts.spans.push({
      id: 'far',
      tokens: ['pa', 'pb'],
      value: 'thing',
      metadata: { umr: { var: 's1t' } },
    });
  });
  const before = doc.graph.nodesById.get('far');
  assert.equal(before.sentence, 1);
  assert.equal(before.aligned, true);
  void doc.problems;
  doc._applyRawPatch((raw) => {
    const L = layersOf(raw);
    L.word.tokens = L.word.tokens.filter((t) => t.id !== word.id);
  });
  const now = fresh(doc);
  assert.equal(doc.graph.nodesById.get('far').aligned, now.graph.nodesById.get('far').aligned);
  assert.equal(doc.graph.nodesById.get('far').aligned, false);
  assert.equal(json(doc.graph.sentences[0]), json(now.graph.sentences[0]));
  assert.equal(json(toUmrSentences(doc.graph)), json(toUmrSentences(now.graph)));
  assert.equal(json(doc.problems), json(now.problems));
});

// validateDocument's `kept` is keyed on the sentence object, which a caller
// may hand it at another position. A sentence that names an earlier
// sentence's variable has its finding under the number it is at now.
test('a kept sentence checked at another position reports its findings under the position it is at', () => {
  const parsed = parseUmrFile(TWO).sentences.map(({ index: _index, ...s }) => s);
  const kept = new WeakMap();
  const a = parsed[0];
  // A sentence of its own that writes a triple naming a variable no sentence
  // defines: an unknown-node-id finding that does not depend on the others.
  const b = { ...parsed[1], docGraph: { var: 's2s0', temporal: [['s2l', ':before', 's9z']] } };
  const first = validateDocument([a, b], { kept });
  const second = validateDocument([b, a], { kept });
  const scratch = validateDocument([b, a]);
  assert.ok(first.some((f) => f.code === 'unknown-node-id' && f.sentence === 2));
  assert.equal(json(second), json(scratch));
});

// The canvas edits one sentence: the gloss lines of every other sentence are
// not worked out again. Counted through the `ilg` reader the graph is handed,
// so a reading that builds every sentence's lines and then hands back the
// kept sentence objects fails here, where the count of kept objects passes.
test('a one-sentence edit reads the gloss lines of that sentence alone', async () => {
  const doc = load(TWO + block(3, '(s3l / leave-02)', 's3l: 2-2'));
  let calls = 0;
  const keep = graphKeeper();
  const build = () =>
    buildDocumentGraph(getUmrLayerInfo(doc.raw), {
      ilg: () => {
        calls += 1;
        return [];
      },
      ilgKey: ['fixed'],
      keep,
    });
  build();
  assert.equal(calls, 3);
  doc._applyRawPatch((raw) => {
    const span = layersOf(raw).concepts.spans.find((x) => x.metadata.umr.var === 's2p');
    span.value = 'thing';
  });
  calls = 0;
  const graph = build();
  assert.equal(calls, 1);
  assert.equal(graph.sentences[1].nodes.find((n) => n.var === 's2p').concept, 'thing');
});
