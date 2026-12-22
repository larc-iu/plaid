import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, parseGrs } from '../src/grew/parser.js';
import { discoveryQueries } from '../src/grew/rewrite/discovery.js';

const LAYERS = {
  sentenceTokenLayer: { id: 'SENT' },
  morphemeTokenLayer: { id: 'MORPH' },
  lemmaLayer: { id: 'LEMMA', relationLayers: [{ id: 'REL' }, { id: 'EREL' }] },
  uposLayer: { id: 'UPOS' },
  xposLayer: { id: 'XPOS' },
  featuresLayer: { id: 'FEATS' },
  relationLayer: { id: 'REL' },
  enhancedRelationLayer: { id: 'EREL' },
};

const wheres = (rule, layers = LAYERS) => discoveryQueries(rule, layers, {}).map((q) => q.where);
const readings = (src, layers) => wheres(parse(src), layers);
const clauses = (where, kind) => where.filter((c) => c[0] === kind);
// The relations a reading asks for as stored loops.
const loops = (where) =>
  clauses(where, 'relation')
    .map((c) => c[2])
    .filter((m) => m.source && m.source === m.target);

test('a rule is asked again for each node that can stand on the root anchor', () => {
  const n = (src) => readings(src).length;
  assert.equal(n('pattern { A [form="__0__"]; X []; A < X }'), 2);
  assert.equal(n('pattern { X []; V [upos=VERB]; X < V }'), 2);
  assert.equal(n('pattern { X []; Y [upos=VERB]; X -[^punct]-> Y }'), 2);
  assert.equal(n('pattern { X []; Y [upos=VERB]; X -[nsubj]-> Y }'), 2);
  assert.equal(n('pattern { X -[obj]-> Y; Z [upos=DET] }'), 2);
  // A word has a feature, a head, or a word before it.
  assert.equal(n('pattern { X [upos=NOUN]; V [upos=VERB]; X < V }'), 1);
  assert.equal(n('pattern { X []; Y []; * -> X; X.lemma = Y.lemma }'), 1);
  assert.equal(n('pattern { X [upos=DET]; Y []; X < Y }'), 1);
  // On the anchor alone a rule finds nothing that is stored.
  assert.equal(n('pattern { X [] }'), 1);
});

test('two nodes stand on the anchor together only where one is written with $', () => {
  assert.equal(readings('pattern { X []; Y []; Z [upos=DET] }').length, 3);
  assert.equal(readings('pattern { X []; Y$ []; Z [upos=DET] }').length, 4);
});

test('an edge from the anchor is asked as a root relation, by the label it has', () => {
  const [, onAnchor] = readings('pattern { X -[obj]-> Y; Y [upos=VERB] }');
  assert.deepEqual(
    loops(onAnchor).map((m) => [m.layer, m.value]),
    [['REL', 'obj']],
  );
  // What else the rule asks of the word stays.
  assert.equal(clauses(onAnchor, 'span').filter((c) => c[2].layer === 'UPOS').length, 1);
  // The word at the other end may be unnamed, and a path begins with one.
  for (const src of ['pattern { X -[obj]-> * }', 'pattern { X -[obj]->> Y }'])
    assert.deepEqual(
      loops(readings(src)[1]).map((m) => m.value),
      ['obj'],
      src,
    );
});

test('a path with no label needs no enhanced layer', () => {
  const layers = { ...LAYERS, enhancedRelationLayer: null };
  const [, onAnchor] = readings('pattern { X ->> Y }', layers);
  assert.deepEqual(
    loops(onAnchor).map((m) => m.layer),
    ['REL'],
  );
});

test('a `without` is left out of the anchor readings', () => {
  const [first, onAnchor] = readings('pattern { X -[obj]-> Y } without { X -[nsubj]-> Z }');
  assert.equal(clauses(first, 'not').length, 1);
  assert.equal(clauses(onAnchor, 'not').length, 0);
});

// The entries a `without` speaks of are the ones the pattern left, so asking
// for a word with none of the lexicon's values would lose sentences.
test('a `without` over a lexicon field is not asked', () => {
  const rule = (without) =>
    parseGrs(
      `pattern { X [lemma=lex.w] } without { ${without} } commands { X.Done = Yes }\n#BEGIN lex\nw\tp\ndog\tVERB\ncat\tNOUN\n#END`,
    ).rules[0];
  const nots = (without) => clauses(wheres(rule(without))[0], 'not').length;
  assert.equal(nots('X [upos=lex.p]'), 0);
  assert.equal(nots('X.upos = lex.p'), 0);
  assert.equal(nots('X [upos=NOUN]'), 1);
});
