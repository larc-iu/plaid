import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, parseGrs } from '../src/grew/parser.js';

const onlyBlock = (s) => parse(s).blocks[0];
const items = (s) => onlyBlock(s).items;

test('node with features, disjunction of values', () => {
  const [node] = items('pattern { X [upos=VERB, Number=Sing|Plur, !Person] }');
  assert.equal(node.kind, 'node');
  assert.equal(node.id, 'X');
  assert.equal(node.alts.length, 1);
  const [upos, num, person] = node.alts[0];
  assert.deepEqual(upos, { name: 'upos', op: '=', value: { type: 'lit', value: 'VERB' } });
  assert.equal(num.op, '=');
  assert.deepEqual(num.value, {
    type: 'disj',
    items: [
      { type: 'lit', value: 'Sing' },
      { type: 'lit', value: 'Plur' },
    ],
  });
  assert.deepEqual(person, { name: 'Person', op: 'undefined', value: null });
});

test('node feature-structure disjunction with |', () => {
  const [node] = items('pattern { X [upos=VERB,Tense=Past] | [upos=ADJ] }');
  assert.equal(node.alts.length, 2);
  assert.equal(node.alts[0].length, 2);
  assert.equal(node.alts[1].length, 1);
});

test('inequality feature and regex value', () => {
  const [a, b] = items('pattern { X [Tense<>Fut]; Y [lemma=re"^be"] }');
  assert.equal(a.alts[0][0].op, '<>');
  assert.deepEqual(b.alts[0][0].value, { type: 'regex', pattern: '^be', flavor: 're', flags: '' });
});

test('labeled edge, label disjunction, negation, subtype, regex', () => {
  assert.deepEqual(items('pattern { X -[nsubj]-> Y }')[0], {
    kind: 'edge',
    id: null,
    src: { wild: false, id: 'X' },
    tgt: { wild: false, id: 'Y' },
    label: { type: 'list', labels: ['nsubj'], negated: false },
  });
  assert.deepEqual(items('pattern { X -[nsubj|obj]-> Y }')[0].label, {
    type: 'list',
    labels: ['nsubj', 'obj'],
    negated: false,
  });
  assert.deepEqual(items('pattern { X -[^nsubj|obj]-> Y }')[0].label, {
    type: 'list',
    labels: ['nsubj', 'obj'],
    negated: true,
  });
  assert.deepEqual(items('pattern { X -[nsubj:pass]-> Y }')[0].label, {
    type: 'list',
    labels: ['nsubj:pass'],
    negated: false,
  });
  assert.deepEqual(items('pattern { X -[1=nsubj,2=pass]-> Y }')[0].label, {
    type: 'features',
    feats: [
      { key: '1', val: 'nsubj' },
      { key: '2', val: 'pass' },
    ],
  });
  assert.equal(items('pattern { X -[re".*subj"]-> Y }')[0].label.type, 'regex');
});

test('any edge, named edge, wildcard endpoints', () => {
  assert.deepEqual(items('pattern { X -> Y }')[0].label, { type: 'any' });
  assert.deepEqual(items('pattern { e: X -[obj]-> Y }')[0].id, 'e');
  assert.deepEqual(items('pattern { * -[nsubj]-> Y }')[0].src, { wild: true });
  assert.deepEqual(items('pattern { X -[nsubj]-> * }')[0].tgt, { wild: true });
});

test('ordering, dominance (plain + labeled), crossing', () => {
  assert.deepEqual(items('pattern { X < Y }')[0], {
    kind: 'order',
    op: '<',
    left: 'X',
    right: 'Y',
    line: 1,
  });
  assert.deepEqual(items('pattern { X << Y }')[0], {
    kind: 'order',
    op: '<<',
    left: 'X',
    right: 'Y',
    line: 1,
  });
  const dom = items('pattern { X ->> Y }')[0];
  assert.equal(dom.kind, 'dominates');
  assert.deepEqual(dom.label, { type: 'any' });
  assert.equal(items('pattern { X -[nsubj]->> Y }')[0].label.labels[0], 'nsubj');
  assert.deepEqual(items('pattern { e1 >< e2 }')[0], {
    kind: 'cross',
    left: 'e1',
    right: 'e2',
    line: 1,
  });
});

test('cross-node feature comparison vs single-node feature constraint', () => {
  assert.deepEqual(items('with { X.lemma = Y.lemma }')[0], {
    kind: 'featcmp',
    left: { node: 'X', feat: 'lemma' },
    op: '=',
    right: { node: 'Y', feat: 'lemma' },
    line: 1,
  });
  assert.deepEqual(items('with { X.lemma <> Y.lemma }')[0].op, '<>');
  const nf = items('with { X.lemma = "be" }')[0];
  assert.equal(nf.kind, 'nodefeat');
  assert.deepEqual(nf.value, { type: 'lit', value: 'be' });
});

test('delta / length with comparisons and negative numbers', () => {
  assert.deepEqual(items('pattern { delta(X,Y) = 3 }')[0], {
    kind: 'dist',
    fn: 'delta',
    a: 'X',
    b: 'Y',
    op: '=',
    n: 3,
  });
  assert.deepEqual(items('pattern { length(X,Y) <= 4 }')[0].op, '<=');
  assert.equal(items('pattern { delta(X,Y) = -3 }')[0].n, -3);
});

test('global flags and metadata', () => {
  assert.deepEqual(parse('global { is_projective }').blocks[0].items[0], {
    kind: 'globalflag',
    name: 'is_projective',
    line: 1,
  });
  assert.equal(parse('global { is_not_cyclic }').blocks[0].items[0].name, 'is_not_cyclic');
  const meta = parse(String.raw`global { text = re"\baux\b" }`).blocks[0].items[0];
  assert.equal(meta.kind, 'globalmeta');
  assert.equal(meta.key, 'text');
});

test('non-injective $ recorded at request level', () => {
  const r = parse('pattern { X -[ARG0]-> A; X -[ARG1]-> B$ }');
  assert.deepEqual(r.nonInjective, ['B']);
});

test('multiple blocks', () => {
  const r = parse('pattern { X [upos=VERB] } without { X -[obj]-> Y } global { is_projective }');
  assert.deepEqual(
    r.blocks.map((b) => b.type),
    ['pattern', 'without', 'global'],
  );
});

test('parse errors carry location', () => {
  assert.throws(
    () => parse('pattern { X [upos=] }'),
    (e) => e.name === 'GrewParseError' && e.line === 1,
  );
  assert.throws(
    () => parse('foo { X }'),
    (e) => /block keyword/.test(e.message),
  );
});

// `e.label` on a named edge read as a feature of a new node called e, and the
// search said "No matching sentences." with no word (H3-6-3). A pattern names
// an edge's label in the edge, and anything else said of a named edge is
// refused, in a search and in a rule alike.
test('an edge label cut short is a parse error', () => {
  assert.throws(() => parse('pattern { X -[1=nsubj,'), /Expected a feature name/);
  assert.throws(() => parse('pattern { X -[1=nsubj,]-> Y }'), /Expected a feature name/);
});

test('a constraint on a named edge in a pattern is refused, not read as a node', () => {
  const refused = [
    'pattern { e: V -[nsubj]-> S; e.label = nsubj }',
    'pattern { e: V -> S; e.label = "obj" }',
    'pattern { e: X -[nsubj]-> Y; f: X -[obj]-> Z; e.label = f.label }',
    'pattern { X []; X.lemma = e.label } pattern { e: X -> Y }',
    'pattern { e: V -> S } without { e.label = obj }',
  ];
  for (const src of refused) {
    assert.throws(
      () => parse(src),
      (e) =>
        e.name === 'GrewUnsupportedError' &&
        e.feature === 'edge-constraint' &&
        /in the edge: e: X -\[nsubj\]-> Y/.test(e.message),
      src,
    );
  }
  assert.throws(
    () => parseGrs('pattern { e: V -> O; e.label = "obj" } commands { e.label = "dobj" }'),
    (e) => e.feature === 'edge-constraint',
  );
  // A node's feature, and an edge's label in commands, are as before.
  assert.equal(parse('pattern { e: V -> S; V.upos = VERB }').blocks[0].items[1].kind, 'nodefeat');
  assert.equal(
    parseGrs('pattern { e: V -[obj]-> O } commands { e.label = "dobj" }').rules.length,
    1,
  );
});

const refused = (src, read = parse) => {
  try {
    read(src);
  } catch (e) {
    return e.message;
  }
  return null;
};

// ud-grew-search-r2#1: a name holds no brackets, so Grew writes `A[b]` as
// `A__b`, and the stored `Number[psor]=Sing` was never found.
test('a layered feature is written with two underscores', () => {
  const { blocks } = parse(
    'pattern { X [Number__psor=Sing, !Gender__psor]; X.Number__psor = Y.Case }',
  );
  const [node, cmp] = blocks[0].items;
  assert.deepEqual(
    node.alts[0].map((f) => f.name),
    ['Number[psor]', 'Gender[psor]'],
  );
  assert.equal(cmp.left.feat, 'Number[psor]');
  const { rules } = parseGrs(
    'pattern { X [lemma=lex.w__x] } commands { X.Number__psor = Sing; del_feat X.a__b }\n#BEGIN lex\nw__x\tp\na\tb\n#END',
  );
  assert.deepEqual(
    rules[0].commands.map((c) => c.feat),
    ['Number[psor]', 'a[b]'],
  );
  assert.equal(rules[0].lexicons.lex.fields[0], rules[0].blocks[0].items[0].alts[0][0].value.field);
});

// ud-grew-search-r6#1: it was a feature of a word called `meta`, so a
// `without` left nothing out.
test('sentence metadata outside its block is refused, naming the block', () => {
  assert.equal(
    refused('pattern { X []; meta.genre = "news" }'),
    '`meta.genre` is asked in a block of its own: global { genre = "…" }',
  );
  assert.equal(
    refused('pattern { X [] } without { global.sent_id = "a" }'),
    '`global.sent_id` is asked in a block of its own: global { sent_id <> "…" }',
  );
  assert.equal(refused('pattern { X [] } global { meta.genre = "news" }'), null);
});

// ud-grew-search-r6#2: the edge's name was bound to some other word.
test('an edge named where a word belongs is refused', () => {
  for (const clause of ['Z << e', 'e < Z', 'delta(Z, e) = 1', 'e -> Z', 'e [upos=VERB]'])
    assert.match(
      refused(`pattern { e: X -[nsubj]-> Y; Z []; ${clause} }`) ?? '',
      /^`e` names an edge/,
      clause,
    );
  assert.match(
    refused('pattern { e: X -> Y } without { Z << e } commands { X.a = b }', parseGrs) ?? '',
    /names an edge/,
  );
  assert.equal(refused('pattern { e: X -> Y; f: Z -> W; e >< f }'), null);
});

// ud-grew-search-r1#4: only the first `E:` is the prefix.
test('a second E: in a relation regex is refused', () => {
  for (const regex of ['E:nsubj|E:obj', '^E:nsubj|E:obj', 'nsubj|E:obj'])
    assert.match(refused(`pattern { X -[re"${regex}"]-> Y }`) ?? '', /goes once/, regex);
  for (const regex of ['E:(nsubj|obj)', 'nsubj', '^E:x', 'TYPE:x'])
    assert.equal(refused(`pattern { X -[re"${regex}"]-> Y }`), null, regex);
});

// x-unicode-offsets-r5#2
test('a character outside the BMP that is not expected is named whole', () => {
  const c = String.fromCodePoint(0x1e922);
  assert.equal(refused(`pattern { X [form=${c}] }`), `Unexpected character '${c}'`);
});
