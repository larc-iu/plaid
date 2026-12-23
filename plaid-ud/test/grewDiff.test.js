import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConlluDocument } from '../src/domain/ConlluDocument.js';
import { rawDocFromConllu } from './helpers/rawDoc.js';
import { parseGrs } from '../src/grew/parser.js';
import { graphFromSentence } from '../src/grew/rewrite/graph.js';
import { rewriteSentence } from '../src/grew/rewrite/engine.js';
import { diffGraphs } from '../src/grew/rewrite/diff.js';
import { LEMMA_FROM_FORM } from '../src/domain/newUdWord.js';

const CONLLU = [
  '# text = del perro vio',
  '1-2\tdel\t_\t_\t_\t_\t_\t_\t_\t_',
  '1\tde\tde\tADP\t_\t_\t3\tcase\t_\t_',
  '2\tel\tel\tDET\t_\tDefinite=Def|PronType=Art\t3\tdet\t_\t_',
  '3\tperro\tperro\tNOUN\tNN\tGender=Masc|Number=Sing\t4\tnsubj\t_\t_',
  '4\tvio\t_\tVERB\t_\t_\t0\troot\t_\t_',
].join('\n');

const setup = () => {
  const doc = new ConlluDocument({ raw: rawDocFromConllu(CONLLU) });
  const li = doc.layerInfo;
  const before = graphFromSentence(doc.sentences[0]);
  return { doc, li, before };
};
const run = (src) => {
  const { li, before } = setup();
  const { graph: after } = rewriteSentence(parseGrs(src), before);
  return { before, after, ...diffGraphs(before, after, li) };
};
const ops = (writes) => writes.map((w) => w.op);

test('column and FEATS changes become span writes with the old metadata', () => {
  const r = run(`pattern { N [upos=NOUN] } without { N [Done] } commands {
    N.upos = PROPN; N.xpos = NNP; N.Gender = Fem; N.Done = Yes; del_feat N.Number; N.lemma = "perr" }`);
  assert.deepEqual(
    r.changes.map((c) => c.text),
    [
      'perro: lemma perro → perr',
      'perro: upos NOUN → PROPN',
      'perro: xpos NN → NNP',
      'perro: Done=Yes added',
      'perro: Gender Masc → Fem',
      'perro: Number=Sing removed',
    ],
  );
  assert.deepEqual(ops(r.writes.main), [
    'updateSpan',
    'updateSpan',
    'updateSpan',
    'createSpan',
    'updateSpan',
    'deleteSpan',
  ]);
  const upos = r.writes.main[1];
  assert.equal(upos.id, r.before.nodes.get(r.before.order[3]).spanIds.upos);
  assert.equal(upos.value, 'PROPN');
  assert.equal(r.writes.main[3].value, 'Done=Yes');
  assert.equal(r.writes.main[3].layer, 'features-layer');
  assert.equal(r.writes.main[4].value, 'Gender=Fem');
  assert.equal(r.writes.tokens.length + r.writes.lemmaCreates.length, 0);
  assert.deepEqual(r.errors, []);
});

test('a missing column is created; a form equal to the text drops the Form span', () => {
  let r = run('pattern { V [upos=VERB] } without { V [xpos] } commands { V.xpos = VBD }');
  assert.deepEqual(ops(r.writes.main), ['createSpan']);
  assert.equal(r.writes.main[0].layer, 'xpos-layer');
  // "de" is a multi-word token member: it carries a Form span. Setting the
  // form to the token text "del" removes it; any other form updates it.
  r = run('pattern { X [form="de"] } commands { X.form = "del" }');
  assert.deepEqual(ops(r.writes.main), ['deleteSpan']);
  r = run('pattern { X [form="de"] } commands { X.form = "d" }');
  assert.deepEqual(ops(r.writes.main), ['updateSpan']);
  // A one-word token has no Form span; a new form creates one.
  r = run('pattern { X [form="perro"] } commands { X.form = "perra" }');
  assert.deepEqual(ops(r.writes.main), ['createSpan']);
  assert.equal(r.writes.main[0].layer, 'form-layer');
});

// A word with no LEMMA but a place in the tree has a null-valued Lemma span
// from the import, since a relation hangs off one. A word with no lemma AND no
// syntax ("ayer" here) has no span at all, and that is the word a rule handing
// out an edge needs one created for.
const CONLLU_LOOSE = [
  '# text = del perro vio ayer',
  '1-2\tdel\t_\t_\t_\t_\t_\t_\t_\t_',
  '1\tde\tde\tADP\t_\t_\t3\tcase\t_\t_',
  '2\tel\tel\tDET\t_\tDefinite=Def|PronType=Art\t3\tdet\t_\t_',
  '3\tperro\tperro\tNOUN\tNN\tGender=Masc|Number=Sing\t4\tnsubj\t_\t_',
  '4\tvio\tver\tVERB\t_\t_\t0\troot\t_\t_',
  '5\tayer\t_\tADV\t_\t_\t_\t_\t_\t_',
].join('\n');

test('edges: relabel, delete, create, and endpoint moves; lemma spans come first', () => {
  const doc = new ConlluDocument({ raw: rawDocFromConllu(CONLLU_LOOSE) });
  const before = graphFromSentence(doc.sentences[0]);
  const { graph: after } = rewriteSentence(
    parseGrs(`pattern { e: N -[det]-> D; N -[case]-> C; V [upos=VERB]; A [upos=ADV] } commands {
    e.label = "amod"; del_edge N -[case]-> C; add_edge V -[advmod]-> A; shift_out N =[amod]=> V } strat main { rule }`),
    before,
  );
  const r = { before, after, ...diffGraphs(before, after, doc.layerInfo) };
  assert.deepEqual(
    r.changes.map((c) => c.text),
    [
      'perro → de: case removed',
      'vio → el: det → amod',
      'amod of el: head perro → vio',
      'vio → ayer: advmod added',
      'ayer: lemma ayer added',
    ],
  );
  assert.deepEqual(ops(r.writes.main), [
    'deleteRelation',
    'updateRelation',
    'setSource',
    'createRelation',
  ]);
  assert.deepEqual(ops(r.writes.lemmaCreates), ['createSpan']);
  // No lemma of its own, so the span is seeded from the word's substring.
  assert.equal(r.writes.lemmaCreates[0].value, 'ayer');
  assert.equal(r.writes.lemmaCreates[0].layer, 'lemma-layer');
  const create = r.writes.main[3];
  assert.equal(create.tgt, r.writes.lemmaCreates[0].node);
  assert.equal(create.value, 'advmod');
});

// A lemma the rewrite makes only to hang an edge on is the rule's, as the
// editor's arc makes it (newUdWord.js lemmaFromForm): the word's Form, not
// its whole token's text, under the rule's stamp, so a parser may replace it.
test("a lemma made to hang a new edge on is the lemma-from-form rule's", () => {
  const conllu = [
    '# text = del perro vio',
    '1-2\tdel\t_\t_\t_\t_\t_\t_\t_\t_',
    '1\tde\t_\tADP\t_\t_\t_\t_\t_\t_',
    '2\tel\tel\tDET\t_\t_\t3\tdet\t_\t_',
    '3\tperro\tperro\tNOUN\t_\t_\t4\tnsubj\t_\t_',
    '4\tvio\tver\tVERB\t_\t_\t0\troot\t_\t_',
  ].join('\n');
  const doc = new ConlluDocument({ raw: rawDocFromConllu(conllu) });
  const before = graphFromSentence(doc.sentences[0]);
  const { graph: after } = rewriteSentence(
    parseGrs(`pattern { N [upos=NOUN]; C [upos=ADP] } without { N -> C } commands {
    add_edge N -[case]-> C }`),
    before,
  );
  const r = diffGraphs(before, after, doc.layerInfo);
  const [made] = r.writes.lemmaCreates;
  assert.equal(made.value, 'de');
  assert.deepEqual(made.metadata, LEMMA_FROM_FORM);
  assert.ok(r.changes.some((c) => c.text === 'de: lemma de added'));
});

test('del_node deletes the token (or just the word of a multi-word token) and nothing under it', () => {
  let r = run('pattern { X [form="perro"] } commands { del_node X }');
  assert.deepEqual(
    r.changes.map((c) => c.text),
    ['perro: word deleted'],
  );
  const perro = r.before.nodes.get(r.before.order[3]);
  assert.deepEqual(r.writes.tokens, [{ op: 'deleteToken', id: perro.wordId }]);
  // Its relations cascade. That of a word it heads is deleted before any
  // relation moves: in a document whose writes take several requests, the word
  // had two heads at the end of one, which the server refused.
  const headed = [...r.before.edges.values()].filter((e) => e.src === perro.id);
  assert.ok(headed.length);
  assert.deepEqual(
    r.writes.main,
    headed.map((e) => ({ op: 'deleteRelation', id: e.id })),
  );
  r = run('pattern { X [form="el"] } commands { del_node X }');
  assert.deepEqual(r.writes.tokens, [{ op: 'deleteToken', id: r.before.order[2] }]);
});

// N1-CASCADE-3: another layer under the words (any app's) holds a gloss and a
// vocabulary link on "perro" and a gloss on "del". The line of a word whose
// token goes says what goes with it, and the row counts it for Apply. A word
// of a multi-word token goes alone, and takes nothing of theirs.
test('del_node says what the deleted token takes on the other layers', () => {
  const raw = rawDocFromConllu(CONLLU);
  const layers = raw.textLayers[0].tokenLayers;
  const [sentences, words, synWords] = layers;
  words.parentTokenLayer = sentences.id;
  synWords.parentTokenLayer = words.id;
  const body = raw.textLayers[0].text.body;
  const word = (form) => words.tokens.find((t) => body.slice(t.begin, t.end) === form);
  layers.push({
    id: 'other',
    parentTokenLayer: words.id,
    tokens: [
      { id: 'o1', begin: word('perro').begin, end: word('perro').end },
      { id: 'o2', begin: word('del').begin, end: word('del').end },
    ],
    spanLayers: [
      {
        id: 'other-gloss',
        spans: [
          { id: 'g1', tokens: ['o1'], value: 'dog' },
          { id: 'g2', tokens: ['o2'], value: 'of.the' },
        ],
      },
    ],
    vocabs: [{ id: 'v', vocabLinks: [{ id: 'k', tokens: ['o1'] }] }],
  });
  const doc = new ConlluDocument({ raw });
  const diff = (src) => {
    const before = graphFromSentence(doc.sentences[0]);
    const { graph: after } = rewriteSentence(parseGrs(src), before);
    return diffGraphs(before, after, doc.layerInfo);
  };
  let r = diff('pattern { X [form="perro"] } commands { del_node X }');
  assert.deepEqual(
    r.changes.map((c) => c.text),
    ['perro: word deleted, with 1 annotation and 1 vocabulary link'],
  );
  assert.equal(r.changes[0].loss, true);
  assert.deepEqual(r.loss, { annotations: 1, links: 1, shortened: { annotations: 0, links: 0 } });
  r = diff('pattern { X [form="el"] } commands { del_node X }');
  assert.deepEqual(
    r.changes.map((c) => c.text),
    ['el: word deleted'],
  );
  assert.deepEqual(r.loss, { annotations: 0, links: 0, shortened: { annotations: 0, links: 0 } });
});

// REV-N5-APPS R7: a link over two deleted words is one link, in the row's count
// and on the lines. R5: a bare segmentation counts. R8: a link that keeps a
// word the rule leaves is shortened, and said apart.
test('del_node over two words counts what they share once', () => {
  const raw = rawDocFromConllu(CONLLU);
  const layers = raw.textLayers[0].tokenLayers;
  const [sentences, words, synWords] = layers;
  words.parentTokenLayer = sentences.id;
  synWords.parentTokenLayer = words.id;
  const body = raw.textLayers[0].text.body;
  const word = (form) => words.tokens.find((t) => body.slice(t.begin, t.end) === form);
  const perro = word('perro');
  const vio = word('vio');
  const del = word('del');
  layers.push({
    id: 'other',
    parentTokenLayer: words.id,
    tokens: [{ id: 'o1', begin: perro.begin, end: perro.end, metadata: { form: 'perro' } }],
    spanLayers: [],
    vocabs: [
      {
        id: 'v',
        vocabLinks: [
          { id: 'both', tokens: [perro.id, vio.id] },
          { id: 'cut', tokens: [del.id, perro.id] },
        ],
      },
    ],
  });
  const doc = new ConlluDocument({ raw });
  const before = graphFromSentence(doc.sentences[0]);
  const { graph: after } = rewriteSentence(
    parseGrs('pattern { N [form="perro"]; V [form="vio"] } commands { del_node N; del_node V }'),
    before,
  );
  const r = diffGraphs(before, after, doc.layerInfo);
  assert.deepEqual(r.loss, {
    annotations: 1,
    links: 1,
    shortened: { annotations: 0, links: 1 },
  });
  assert.deepEqual(
    r.changes.filter((c) => c.kind === 'node').map((c) => c.text),
    [
      'perro: word deleted, with 1 annotation',
      'vio: word deleted, with 1 vocabulary link, and shortens 1 vocabulary link',
    ],
  );
});

// The project's rules allow one head a word and no cycle, so a sentence the
// rule leaves with either is an error, never a write the server refuses.
test('a second head is an error', () => {
  const r = run(
    'pattern { V [upos=VERB]; D [upos=DET] } commands { add_edge V -[det]-> D } strat main { rule }',
  );
  assert.deepEqual(r.errors, ['el would have 2 heads.']);
});

test('a feature or a label left empty is an error, and one filled again is not', () => {
  const after = (commands) =>
    run(`pattern { V [upos=VERB]; N [upos=NOUN]; e: V -> N } commands { ${commands} }
         strat main { rule }`).errors;
  assert.deepEqual(after('N.Note = ""'), ['perro.Note cannot be empty.']);
  assert.deepEqual(after('N.lemma = ""'), ['perro.lemma cannot be empty.']);
  assert.deepEqual(after('e.label = ""'), ['vio → perro cannot be empty.']);
  assert.deepEqual(after('N.lemma = ""; N.lemma = "x"'), []);
});

test('an edge to the root anchor is an error', () => {
  const d = run(
    'pattern { A [form="__0__"]; V [upos=VERB] } commands { add_edge V -[dep]-> A } strat main { rule }',
  );
  assert.ok(d.errors.includes('(root) would have a head.'), JSON.stringify(d.errors));
});

test('a root that gains a head is an error: being the root counts', () => {
  const r = run(
    'pattern { V [upos=VERB]; N [upos=NOUN] } commands { add_edge N -[dep]-> V } strat main { rule }',
  );
  assert.deepEqual(r.errors, ['vio would have 2 heads.']);
});

test('a cycle is an error', () => {
  const r = run(
    'pattern { N [upos=NOUN]; D [form="el"]; V [upos=VERB]; e: V -[nsubj]-> N } commands { del_edge e; add_edge D -[dep]-> N } strat main { rule }',
  );
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /^(el, perro|perro, el) would form a cycle\.$/);
});

test('a word made its own head is an error', () => {
  const r = run(
    'pattern { D [form="el"]; N [upos=NOUN]; e: N -[det]-> D } commands { del_edge e; add_edge D -[dep]-> D } strat main { rule }',
  );
  assert.deepEqual(r.errors, ['el would head itself.']);
});

test("a cycle the stored tree already holds is not the rule's error", () => {
  const doc = new ConlluDocument({
    raw: rawDocFromConllu(
      [
        '# text = a b c',
        '1\ta\ta\tX\t_\t_\t2\tdep\t_\t_',
        '2\tb\tb\tX\t_\t_\t1\tdep\t_\t_',
        '3\tc\tc\tVERB\t_\t_\t0\troot\t_\t_',
      ].join('\n'),
    ),
  });
  const before = graphFromSentence(doc.sentences[0]);
  const { graph: after } = rewriteSentence(
    parseGrs('pattern { V [upos=VERB] } without { V [lemma="see"] } commands { V.lemma = "see" }'),
    before,
  );
  assert.deepEqual(diffGraphs(before, after, doc.layerInfo).errors, []);
});

test('the root is a self-loop on the server: a root move writes both endpoints', () => {
  // shift_in moves every incoming edge of "saw", the anchor's root edge
  // included: "dog" becomes the root.
  const doc = new ConlluDocument({
    raw: rawDocFromConllu(
      [
        '# text = the dog saw',
        '1\tthe\tthe\tDET\t_\t_\t2\tdet\t_\t_',
        '2\tdog\tdog\tNOUN\t_\t_\t3\tnsubj\t_\t_',
        '3\tsaw\tsee\tVERB\t_\t_\t0\troot\t_\t_',
      ].join('\n'),
    ),
  });
  const before = graphFromSentence(doc.sentences[0]);
  const grs = parseGrs(
    'pattern { V [form="saw"]; N [form="dog"] } commands { del_edge V -[nsubj]-> N; shift_in V ==> N } strat main { rule }',
  );
  const { graph: after } = rewriteSentence(grs, before);
  const r = diffGraphs(before, after, doc.layerInfo);
  assert.deepEqual(
    r.changes.map((c) => c.text),
    ['saw → dog: nsubj removed', 'root from (root): saw → dog'],
  );
  // One relation: the old saw self-loop becomes a dog self-loop.
  assert.deepEqual(ops(r.writes.main), ['deleteRelation', 'setTarget', 'setSource']);
  const dog = before.order[2];
  assert.equal(r.writes.main[1].node, dog);
  assert.equal(r.writes.main[2].node, dog);
  assert.equal(r.writes.main[1].id, r.writes.main[2].id);
  assert.deepEqual(r.errors, []);
});

// Core stores every string composed (NFC), so a rule that writes the value a
// word holds in another Unicode form changes nothing, and the diff writes
// nothing for it (REV-PROVEDIT-1).
test('a value written decomposed over the same value composed is no change', () => {
  const nfc = 'caf' + String.fromCodePoint(0xe9);
  const nfd = 'cafe' + String.fromCodePoint(0x301);
  const doc = new ConlluDocument({
    raw: rawDocFromConllu(
      [`# text = ${nfc}`, `1\t${nfc}\t${nfc}\tNOUN\t_\t_\t0\troot\t_\t_`].join('\n'),
    ),
  });
  const before = graphFromSentence(doc.sentences[0]);
  // The engine refuses such a rule as one that changes nothing, so the
  // rewritten graph is made by hand, as another writer of the graph could.
  const after = graphFromSentence(doc.sentences[0]);
  after.nodes.get(after.order[0]).lemma = nfd;
  const r = diffGraphs(before, after, doc.layerInfo);
  assert.deepEqual(r.changes, []);
  assert.deepEqual(r.writes.main, []);
});

// A file may give a word one feature twice, and the import keeps both spans. A
// rule that sets or removes the feature speaks of the feature, so no value of
// it may be left behind.
test('a feature a word has twice is set and removed whole, and is no one value to read', () => {
  const raw = rawDocFromConllu(
    [
      '1\ta\ta\tDET\t_\tCase=Acc|Case=Nom|Number=Sing\t2\tdet\t_\t_',
      '2\tb\tb\tNOUN\t_\t_\t0\troot\t_\t_',
    ].join('\n'),
  );
  const after = (commands) => {
    const doc = new ConlluDocument({ raw: structuredClone(raw) });
    const g = graphFromSentence(doc.sentences[0]);
    const src = `pattern { X [upos=DET, !Done]; Y [upos=NOUN] } commands { ${commands}; X.Done = Yes }`;
    const d = diffGraphs(g, rewriteSentence(parseGrs(src), g).graph, doc.layerInfo);
    return {
      text: d.changes.map((c) => c.text),
      writes: d.writes.main.map((w) => [w.op, w.value]),
      ids: d.writes.main.filter((w) => w.id).map((w) => w.id),
    };
  };
  const set = after('X.Case = Gen');
  assert.deepEqual(set.text, ['a: Case=Acc removed', 'a: Case Nom → Gen', 'a: Done=Yes added']);
  assert.deepEqual(set.writes, [
    ['deleteSpan', undefined],
    ['updateSpan', 'Case=Gen'],
    ['createSpan', 'Done=Yes'],
  ]);
  assert.equal(new Set(set.ids).size, 2);
  const removed = after('del_feat X.Case');
  assert.deepEqual(removed.text.slice(0, 2), ['a: Case=Acc removed', 'a: Case=Nom removed']);
  assert.equal(new Set(removed.ids).size, 2);
  // A rule that leaves the feature alone leaves both values.
  assert.deepEqual(after('X.Number = Plur').text, ['a: Done=Yes added', 'a: Number Sing → Plur']);
  for (const commands of ['Y.Case = X.Case', 'append_feats X ==> Y'])
    assert.throws(() => after(commands), /X\.Case has 2 values\./, commands);
  assert.doesNotThrow(() => after('append_feats Y ==> X'));
});
