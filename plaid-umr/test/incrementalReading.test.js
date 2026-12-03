// How much of a document an edit reads again. An edit on the canvas changes
// one sentence, and the graph, the file sentences and the findings of every
// other sentence must be handed back as they were rather than worked out
// again: on a 700-sentence document each whole reading cost about 300 ms
// per edit. Counted here through the document's own keepers, so a change
// that brings the whole-document reading back fails. And the cases of the
// reading that cross sentences, each a case the counting must not skip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseUmrFile } from '../src/domain/format/umrFile.js';
import { planImport } from '../src/domain/umrImport.js';
import { UmrDocument } from '../src/domain/UmrDocument.js';
import { rawFromPlan } from './rawFromPlan.js';
import { recordingClient } from './recordingClient.js';
import { layersOf } from './igtEdits.js';

const FIXTURE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'umr',
  'english_umr-0001.umr',
);

// Counts what is put in a keeper's map from now on: an entry is put when a
// sentence is worked out anew.
const countPuts = (map) => {
  const set = map.set.bind(map);
  const count = { puts: 0 };
  map.set = (key, value) => {
    count.puts += 1;
    return set(key, value);
  };
  return count;
};

const load = (text = fs.readFileSync(FIXTURE, 'utf8')) => {
  const { client } = recordingClient();
  const doc = new UmrDocument({
    raw: rawFromPlan(planImport(parseUmrFile(text).sentences, [])),
    client,
  });
  doc._reload = async () => {};
  const errors = [];
  doc.onError = (msg) => errors.push(msg);
  return { doc, errors };
};

// Read the document as the canvas does, then count what the next reading
// works out anew.
const counting = (doc) => {
  void doc.problemsBySentence;
  const before = { sentences: new Set(doc.graph.sentences), problems: new Set(doc.problems) };
  const fileSentences = countPuts(doc._keeper.umr);
  const checked = countPuts(doc._keptFindings);
  return () => {
    void doc.problemsBySentence;
    return {
      sentences: doc.graph.sentences.filter((s) => !before.sentences.has(s)).length,
      fileSentences: fileSentences.puts,
      checked: checked.puts,
      findings: doc.problems.filter((p) => !before.problems.has(p)).length,
      fresh: doc.problems.filter((p) => !before.problems.has(p)),
    };
  };
};

// The checks that run over the whole document whatever changed, whose
// findings are made anew each time.
const WHOLE = new Set([
  'temporal-mismatch',
  'coref-wiki-mismatch',
  'edge-across-sentences',
  'unreached-by-root',
  'non-unique-node-id',
  'entry-changed',
]);

const middle = (doc) => doc.sentence(Math.ceil(doc.graph.sentences.length / 2));

test('a role changed reads its one sentence again', async () => {
  const { doc, errors } = load();
  const s = middle(doc);
  const edge = s.edges[0];
  const read = counting(doc);
  assert.ok(await doc.setRole(edge.id, edge.role === ':mod' ? ':manner' : ':mod'), errors.join());
  const counts = read();
  assert.equal(counts.sentences, 1);
  assert.equal(counts.fileSentences, 1);
  assert.equal(counts.checked, 1);
  // The findings of every other sentence are the objects they were, but for
  // the checks over the whole document, which run in full.
  assert.deepEqual(
    counts.fresh.filter((p) => p.sentence !== s.index && !WHOLE.has(p.code)),
    [],
  );
  assert.ok(doc.graph.sentences.length > 20);
});

test('a concept, an attribute and a node made each read their one sentence again', async () => {
  const { doc, errors } = load();
  const s = middle(doc);
  const node = s.nodes.find((n) => n.out.length);
  const edits = [
    () => doc.setConcept(node.id, 'thing'),
    () => doc.setAttrs(node.id, [...node.attrs, { rel: ':polarity', value: '-' }]),
    () =>
      doc.createNode({ sentenceIndex: s.index, concept: 'dog', parentId: node.id, role: ':mod' }),
  ];
  for (const edit of edits) {
    const read = counting(doc);
    assert.ok(await edit(), errors.join());
    const counts = read();
    assert.equal(counts.sentences, 1, `${counts.sentences} sentences anew`);
    assert.equal(counts.fileSentences, 1, `${counts.fileSentences} file sentences anew`);
    // Its own, and a later one whose checks ask what this one defined.
    assert.ok(counts.checked <= 2, `${counts.checked} sentences checked anew`);
  }
});

test('a triple between two sentences reads the two again, and no third', async () => {
  const { doc, errors } = load();
  const a = doc.sentence(3).nodes[0];
  const b = doc.sentence(9).nodes[0];
  const read = counting(doc);
  assert.ok(await doc.createTriple({ source: b.id, target: a.id, rel: ':before' }), errors.join());
  const counts = read();
  // Both nodes wear it, and the later block writes it.
  assert.equal(counts.sentences, 2, `${counts.sentences} sentences anew`);
  assert.equal(counts.fileSentences, 2, `${counts.fileSentences} file sentences anew`);
  assert.ok(counts.checked <= 2, `${counts.checked} sentences checked anew`);
});

test('an edit that changes nothing reads nothing again', () => {
  const { doc } = load();
  const read = counting(doc);
  doc._applyRawPatch(() => {});
  const counts = read();
  assert.deepEqual([counts.sentences, counts.fileSentences, counts.checked], [0, 0, 0]);
});

// Two nodes of sentence 1 store s1p, so the second is read as s1p2: a name
// no node stores, in the whole document. A node of sentence 2 taking s1p2
// moves it on to s1p3, though nothing of sentence 1 changed.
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

test('a name read apart moves on when another sentence takes it', () => {
  const { doc } = load(
    block(
      1,
      '(s1l / leave-02 :ARG0 (s1p / person) :ARG1 (s1r / lunch))',
      's1l: 2-2\ns1p: 1-1\ns1r: 7-7',
    ) + block(2, '(s2l / leave-02 :ARG0 (s2p / person))', 's2l: 2-2\ns2p: 1-1'),
  );
  const setVar = (from, to) =>
    doc._applyRawPatch((raw) => {
      const span = layersOf(raw).concepts.spans.find((x) => x.metadata.umr.var === from);
      span.metadata = { ...span.metadata, umr: { ...span.metadata.umr, var: to } };
    });
  setVar('s1r', 's1p');
  const names = () =>
    doc
      .sentence(1)
      .nodes.map((n) => n.var)
      .sort();
  assert.deepEqual(names(), ['s1l', 's1p', 's1p2']);
  setVar('s2p', 's1p2');
  assert.deepEqual(names(), ['s1l', 's1p', 's1p3']);
});

// A sentence's checks ask whether a name was defined in a sentence before
// it: a node of a later sentence named as an earlier one is reported there,
// and the report goes when the earlier one is renamed, though the later one
// did not change.
test('a finding that names an earlier sentence goes when that sentence changes', async () => {
  const { doc, errors } = load(
    block(1, '(s1l / leave-02 :ARG0 (s1p / person))', 's1l: 2-2\ns1p: 1-1') +
      block(2, '(s2l / leave-02 :ARG0 (s2p / person))', 's2l: 2-2\ns2p: 1-1'),
  );
  doc._applyRawPatch((raw) => {
    const span = layersOf(raw).concepts.spans.find((x) => x.metadata.umr.var === 's2p');
    span.metadata = { ...span.metadata, umr: { ...span.metadata.umr, var: 's1p' } };
  });
  const twice = () =>
    doc.problems.filter((p) => p.code === 'non-unique-node-id' && p.sentence === 2).length;
  assert.equal(twice(), 1);
  const s1p = doc.sentence(1).nodes.find((n) => n.var === 's1p');
  assert.ok(await doc.setVariable(s1p.id, 's1q'), errors.join());
  assert.equal(twice(), 0);
});
