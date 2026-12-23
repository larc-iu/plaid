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

const wheres = (rule) => discoveryQueries(rule, LAYERS, {})?.map((q) => q.where);
const readings = (src) => wheres(parse(src));
const clauses = (where, kind) => where.filter((c) => c[0] === kind);
// The relations a reading asks for as stored loops.
const loops = (where) =>
  clauses(where, 'relation')
    .map((c) => c[2])
    .filter((m) => m.source && m.source === m.target);

test('a rule reads every document where one of its nodes may be the anchor of an ordinary root', () => {
  const all = (src) => readings(src) === undefined;
  assert.equal(all('pattern { A [form="__0__"]; X []; A < X }'), true);
  assert.equal(all('pattern { X []; V [upos=VERB]; X < V }'), true);
  assert.equal(all('pattern { X []; Y [upos=VERB]; X -[^punct]-> Y }'), true);
  assert.equal(all('pattern { X -> Y }'), true);
  assert.equal(all('pattern { X ->> Y }'), true);
  assert.equal(all('pattern { X -[1=root]-> Y }'), true);
  assert.equal(all('pattern { X -[!enhanced]-> Y }'), true);
  assert.equal(all('pattern { X -[1=nsubj]-> Y }'), false);
  assert.equal(all('pattern { X -[re"^ro"]-> Y }'), true);
  assert.equal(all('pattern { X -[re"^ob"]-> Y }'), false);
  // A word has a feature, a head, or a word before it.
  assert.equal(all('pattern { X [upos=NOUN]; V [upos=VERB]; X < V }'), false);
  assert.equal(all('pattern { X []; Y []; * -> X; X.lemma = Y.lemma }'), false);
  assert.equal(all('pattern { X [upos=DET]; Y []; X < Y }'), false);
  assert.equal(all('pattern { X []; Y [upos=VERB]; X -[nsubj]-> Y }'), false);
  // On the anchor alone a rule finds nothing that is stored.
  assert.equal(all('pattern { X [] }'), false);
});

test('a node whose edges are no ordinary root is asked for on the anchor apart', () => {
  const n = (src) => readings(src).length;
  assert.equal(n('pattern { X -[obj]-> Y }'), 2);
  assert.equal(n('pattern { X -[^root]-> Y }'), 2);
  assert.equal(n('pattern { X -[obj]-> Y; Y -[det]-> Z }'), 2);
  assert.equal(n('pattern { X [upos=VERB]; X -[obj]-> Y }'), 1);
  assert.equal(n('pattern { X -[obj]-> Y; A -[det]-> B }'), 3);
  // Two nodes stand there together only where one is written with $.
  assert.equal(n('pattern { X -[obj]-> Y; A$ -[det]-> B }'), 4);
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

// A word of a `with` may stand on the anchor too, which a search never says.
test('a node of a `with` is asked for on the anchor apart, by its own block', () => {
  const n = (src) => readings(src)?.length;
  assert.equal(n('pattern { X [upos=VERB] } with { Y -> X }'), undefined);
  assert.equal(n('pattern { X [upos=VERB] } with { X -> Y }'), 1);
  assert.equal(n('pattern { X [upos=VERB] } with { Y -[obj]-> X }'), 2);
  // Two blocks' own nodes may be one word, and so stand there together.
  assert.equal(n('pattern { X [upos=VERB] } with { Y -[obj]-> X } with { Y -[obj]-> Z }'), 4);
  const [, onAnchor] = readings('pattern { X [upos=VERB] } with { Y -[obj]-> X }');
  assert.deepEqual(
    loops(onAnchor).map((m) => [m.layer, m.value]),
    [['REL', 'obj']],
  );
});

test("a word the anchor's clause named is still the pattern's, and no `with` block's own", () => {
  const readingsOf = readings('pattern { A -[obj]-> B; A << Y } with { Y [upos=VERB] }');
  assert.ok(readingsOf.length > 1);
  for (const where of readingsOf.slice(1))
    assert.deepEqual(
      clauses(where, 'token')
        .map((c) => c[1])
        .filter((v) => /_Y$/.test(v)),
      ['?n_Y'],
    );
});

test('a node on the anchor is there in the `with` blocks too, and a `$` of theirs is kept', () => {
  // A block that no edge ties to the pattern is asked in a `not` of its own.
  const flat = (where) =>
    where.flatMap((c) =>
      c[0] === 'not' ? flat(c.slice(1).flatMap((x) => (Array.isArray(x[0]) ? x : [x]))) : [c],
    );
  // X heads two odd roots, one in each block.
  const [, onAnchor] = readings('pattern { X -[obj]-> Y } with { X -[det]-> Z }');
  assert.deepEqual(
    loops(flat(onAnchor)).map((m) => m.value),
    ['obj', 'det'],
  );
  const unlike = (src) => clauses(flat(readings(src)[1]), '!=').length;
  assert.equal(unlike('pattern { X [upos=VERB] } with { P -[obj]-> Q }'), 1);
  assert.equal(unlike('pattern { X [upos=VERB] } with { P -[obj]-> Q$ }'), 0);
});
