import { test } from 'node:test';
import assert from 'node:assert/strict';
import { textRegex } from '../src/grew/regex.js';
import { serverRegex } from '../src/grew/userRegex.js';
import { parseAndCompile } from '../src/grew/index.js';
import { translatePattern } from '../../plaid-ui/src/domain/javaRegex.js';

// Stable, readable layer ids so compiled output is deterministic.
const LI = {
  sentenceTokenLayer: { id: 'SENT' },
  morphemeTokenLayer: { id: 'MORPH' },
  lemmaLayer: { id: 'LEMMA' },
  uposLayer: { id: 'UPOS' },
  xposLayer: { id: 'XPOS' },
  featuresLayer: { id: 'FEATS' },
  relationLayer: { id: 'REL' },
  enhancedRelationLayer: { id: 'EREL' },
};

const compile = (src, opts) => parseAndCompile(src, LI, opts);

const notEquals = (where) => where.filter((c) => c[0] === '!=');

// Recursively collect every clause, descending into or/not groups.
function flat(where) {
  const out = [];
  const walk = (cl) => {
    if (!Array.isArray(cl)) return;
    out.push(cl);
    if (cl[0] === 'not') cl.slice(1).forEach(walk);
    if (cl[0] === 'or') cl.slice(1).forEach((g) => g.forEach(walk));
  };
  where.forEach(walk);
  return out;
}
const clauses = (where, head) => flat(where).filter((c) => c[0] === head);

test('single-node upos query is exact', () => {
  const { query, impossible } = compile('pattern { X [upos=VERB] }');
  assert.equal(impossible, false);
  assert.deepEqual(query, {
    find: ['?S', '?n_X'],
    where: [
      ['token', '?S', { layer: 'SENT' }],
      ['token', '?n_X', { layer: 'MORPH' }],
      ['within', '?n_X', '?S'],
      ['span', '?s1', { layer: 'UPOS', value: 'VERB' }],
      ['covers', '?s1', '?n_X'],
    ],
    return: 'entities',
    orderBy: [
      ['?S', 'doc'],
      ['?S', 'begin'],
    ],
    limit: 200,
  });
});

test('project scope + custom limit', () => {
  const { query } = compile('pattern { X [upos=VERB] }', { projectId: 'P1', limit: 50 });
  assert.deepEqual(query.scope, { projectIds: ['P1'] });
  assert.equal(query.limit, 50);
});

test('labeled edge: relation with lemma-span source/target + injective !=', () => {
  const { query } = compile('pattern { X [upos=VERB]; Y [upos=NOUN]; X -[nsubj]-> Y }');
  const rel = clauses(query.where, 'relation')[0];
  assert.equal(rel[2].layer, 'REL');
  assert.equal(rel[2].value, 'nsubj');
  // source/target are lemma-span vars, each covering the right node token.
  const covers = clauses(query.where, 'covers');
  assert.ok(covers.some((c) => c[2] === '?n_X'));
  assert.ok(covers.some((c) => c[2] === '?n_Y'));
  assert.ok(query.where.some((c) => c[0] === '!=' && c[1] === '?n_X' && c[2] === '?n_Y'));
});

test('value list (upos=VERB|AUX) is an array, no extra branches', () => {
  const { query } = compile('pattern { X [upos=VERB|AUX] }');
  const span = clauses(query.where, 'span')[0];
  assert.deepEqual(span[2].value, ['VERB', 'AUX']);
});

test('FEATS: equality, defined, inequality, undefined', () => {
  assert.equal(
    clauses(compile('pattern { X [Number=Sing] }').query.where, 'span')[0][2].value,
    'Number=Sing',
  );
  assert.deepEqual(clauses(compile('pattern { X [Number] }').query.where, 'span')[0][2].value, {
    regex: '^Number=',
  });
  assert.deepEqual(
    clauses(compile('pattern { X [Number<>Sing] }').query.where, 'span')[0][2].value,
    { regex: '^Number=(?!Sing$)' },
  );
  // !Number -> a not-wrapped FEATS span
  const { query } = compile('pattern { X [!Person] }');
  const not = query.where.find((c) => c[0] === 'not');
  assert.ok(not);
  assert.deepEqual(not[1], ['span', not[1][1], { layer: 'FEATS', value: { regex: '^Person=' } }]);
});

test('upos<> uses a not-exactly regex', () => {
  const span = clauses(compile('pattern { X [upos<>VERB] }').query.where, 'span')[0];
  assert.deepEqual(span[2], { layer: 'UPOS', value: { regex: '^(?!VERB$)' } });
});

// A person's regex goes to the server as the shared translator writes it,
// case folding included, so it carries no flags.
test('regex and pcre values', () => {
  assert.deepEqual(
    clauses(compile('pattern { X [lemma=re"^be"] }').query.where, 'span')[0][2].value,
    { regex: translatePattern('^be').server },
  );
  assert.deepEqual(
    clauses(compile('pattern { X [lemma=/be/i] }').query.where, 'span')[0][2].value,
    { regex: translatePattern('be', { caseInsensitive: true }).server },
  );
});

test('without { X -[obj]-> Y } wraps in not, and Y is another word than X', () => {
  const { query } = compile('pattern { X [upos=VERB] } without { X -[obj]-> Y }');
  const not = query.where.find((c) => c[0] === 'not');
  assert.ok(not);
  const rel = not.slice(1).find((c) => c[0] === 'relation');
  assert.equal(rel[2].value, 'obj');
  assert.deepEqual(notEquals(not.slice(1)), [['!=', '?n_Y', '?n_X']]);
});

test('a node of a `without` is a word no other node is, unless written with $', () => {
  const inside = (src) =>
    notEquals(
      compile(src)
        .query.where.find((c) => c[0] === 'not')
        .slice(1),
    );
  assert.deepEqual(inside('pattern { X [upos=NOUN] } without { Y [upos=NOUN] }'), [
    ['!=', '?n_Y', '?n_X'],
  ]);
  assert.deepEqual(inside('pattern { X []; Y$ [] } without { Z []; W$ []; Z.lemma = W.lemma }'), [
    ['!=', '?n_Z', '?n_X'],
  ]);
  assert.deepEqual(inside('pattern { X []; Y [] } without { Z []; W []; Z < W; X < Z }'), [
    ['!=', '?n_Z', '?n_X'],
    ['!=', '?n_Z', '?n_Y'],
    ['!=', '?n_W', '?n_X'],
    ['!=', '?n_W', '?n_Y'],
    ['!=', '?n_W', '?n_Z'],
  ]);
});

test('a `without` that asks nothing more finds nothing', () => {
  assert.equal(compile('pattern { X [upos=NOUN] } without { X [] }').impossible, true);
  assert.equal(compile('pattern { X [upos=NOUN] } without { X [form] }').impossible, true);
});

test('a root is no dependent of its own word', () => {
  const loops = (src) => notEquals(flat(compile(src).query.where)).filter((c) => /^\?r/.test(c[1]));
  assert.equal(loops('pattern { X [upos=VERB] } without { X -> * }').length, 1);
  assert.equal(loops('pattern { X -[^punct]-> * }').length, 1);
  assert.equal(loops('pattern { X -> Y$ }').length, 1);
  // Two nodes are two words already, and `*` may be the root's own head.
  assert.equal(loops('pattern { X -> Y }').length, 0);
  assert.equal(loops('pattern { * -[nsubj]-> Y }').length, 0);
  // A path from a word to itself goes by another word.
  const [first, around] = clauses(compile('pattern { X ->> Y$ }').query.where, 'or')[0].slice(1);
  assert.deepEqual(notEquals(first), [['!=', '?lem_X', '?lem_Y']]);
  const [, , , [, , step], [, , by], path] = around;
  assert.deepEqual([step.source, step.target, path[1], path[2]], ['?lem_X', by, by, '?lem_Y']);
  assert.equal(clauses(compile('pattern { X ->> X }').query.where, 'or').length, 0);
});

test('an edge with no named end is one of the sentence', () => {
  const tied = (src) => {
    const all = flat(compile(src).query.where);
    const { target } = clauses(all, 'relation').at(-1)[2];
    const word = clauses(all, 'covers').find((c) => c[1] === target)?.[2];
    return clauses(all, 'within').some((c) => c[1] === word && c[2] === '?S');
  };
  assert.ok(tied('pattern { * -[obj]-> * }'));
  assert.ok(tied('pattern { V [upos=VERB] } without { e: * -[obj]-> * }'));
  assert.ok(tied('pattern { V [upos=VERB] } with { * -[obj]-> * }'));
  // The edge of the pattern is tied where the pattern names it.
  assert.ok(!tied('pattern { e: X -> Y } with { e: * -[obj]-> * }'));
});

test('a distance of 0 is one word, not a request with no answer', () => {
  const none = compile('pattern { X []; Y [] } without { delta(X,Y) = 0 }');
  assert.equal(none.impossible, false);
  assert.deepEqual(none.query.where.find((c) => c[0] === 'not')[1], ['=', '?n_X', '?n_Y']);
  assert.equal(compile('pattern { X []; Y$ []; length(X,Y) = 0 }').impossible, false);
});

test('a distance compared with 0 is right for one word named twice', () => {
  const last = (src) => compile(src).query.where.filter((c) => /^(not|precedes)/.test(c[0]));
  // One word is at no distance from itself: 0 >= 0, and not 0 < 0.
  assert.deepEqual(last('pattern { X []; Y$ []; delta(X,Y) >= 0 }'), [
    ['not', ['precedes*', '?n_Y', '?n_X']],
  ]);
  assert.deepEqual(last('pattern { X []; Y$ []; delta(X,Y) < 0 }'), [
    ['precedes*', '?n_Y', '?n_X'],
  ]);
});

test('a sentence text is compared without the space that ends it', () => {
  const find = (src, text) => {
    const { value } = clauses(compile(src).query.where, 'token').find((c) => c[2].value)[2];
    return new RegExp(value.regex).test(text);
  };
  const is = 'global { text = "the dog saw a cat" }';
  const isNot = 'global { text <> "the dog saw a cat" }';
  for (const text of ['the dog saw a cat', 'the dog saw a cat\n', 'the dog saw a cat ']) {
    assert.equal(find(is, text), true);
    assert.equal(find(isNot, text), false);
  }
  for (const text of ['the dog saw a cat too', 'so the dog saw a cat']) {
    assert.equal(find(is, text), false);
    assert.equal(find(isNot, text), true);
  }
  assert.equal(find('global { text = "a (b)"|"c " }', 'c\n'), true);
});

// ud-grew-search-r1#2: `$` came after the space that ends a sentence followed
// by another on its line, so the sentence was never found.
test('a $ in a regex over the sentence text is the end of its words', () => {
  const find = (regex, text) => new RegExp(textRegex(regex)).test(text);
  for (const text of ['ok?', 'ok? ', 'ok?\n']) {
    assert.equal(find(String.raw`\?$`, text), true);
    assert.equal(find('^ok[?$]$', text), true);
  }
  for (const text of ['ok.', 'ok. ', 'ok.\n']) assert.equal(find('[^.?!]$', text), false);
  assert.equal(find('[^.?!]$', 'ok '), true);
  assert.equal(find(String.raw`\?$`, 'ok? yes'), false);
  assert.equal(find(String.raw`\$`, 'ok? '), false);
  const sent = (src) =>
    clauses(compile(src).query.where, 'token').find((c) => c[2].value)[2].value.regex;
  assert.equal(
    sent(String.raw`global { text = re"\?$" }`),
    serverRegex({ type: 'regex', pattern: textRegex(String.raw`\?$`), flavor: 're', flags: '' }),
  );
});

test('<> takes a list, and means none of it', () => {
  const upos = clauses(compile('pattern { X [upos<>NOUN|VERB] }').query.where, 'span')[0];
  assert.equal(upos[2].value.regex, '^(?!(?:NOUN|VERB)$)');
  const feat = clauses(compile('pattern { X [Number<>Sing|Plur] }').query.where, 'span')[0];
  assert.equal(feat[2].value.regex, '^Number=(?!(?:Sing|Plur)$)');
  assert.throws(() => compile('pattern { X [upos<>NOUN|re"V"] }'), /not a regex/);
});

test('two different features are not compared', () => {
  for (const src of [
    'pattern { X.Number = Y.Case }',
    'pattern { X.Number <> Y.Case }',
    'pattern { X.lemma = Y.Gloss }',
  ])
    assert.throws(() => compile(src), /two different features/);
  assert.doesNotThrow(() => compile('pattern { X.lemma = Y.upos }'));
});

test('node feature-structure disjunction -> or with branch tracking', () => {
  const { query } = compile('pattern { X [upos=VERB,Tense=Past] | [upos=ADJ] }');
  const or = query.where.find((c) => c[0] === 'or');
  assert.ok(or);
  assert.equal(or.length - 1, 2); // two groups
});

test('ordering and dominance', () => {
  assert.ok(clauses(compile('pattern { X[]; Y[]; X < Y }').query.where, 'precedes').length === 1);
  assert.ok(clauses(compile('pattern { X[]; Y[]; X << Y }').query.where, 'precedes*').length === 1);
  const dom = clauses(compile('pattern { X[]; Y[]; X ->> Y }').query.where, 'related*')[0];
  assert.equal(dom[3].layer, 'REL');
});

test('is_projective: not-wrapped crossing/root-cover encoding, no recursive related*', () => {
  const proj = compile('pattern { X [upos=VERB] } global { is_projective }');
  const not = proj.query.where.find((c) => c[0] === 'not');
  assert.ok(not, 'expected a not clause');
  const inner = flat([not]);
  assert.ok(
    inner.some((c) => c[0] === 'precedes*'),
    'uses precedence',
  );
  assert.ok(
    inner.some((c) => c[0] === 'relation'),
    'uses relations',
  );
  assert.ok(!inner.some((c) => c[0] === 'related*'), 'avoids the recursive related*');
});

test('is_not_projective: positive top-level crossing/root-cover or, no negation', () => {
  const { query } = compile('pattern { X [] } global { is_not_projective }');
  assert.ok(!query.where.some((c) => c[0] === 'not'), 'positive form has no outer not');
  const or = query.where.find((c) => c[0] === 'or');
  assert.ok(or && or.length - 1 === 2, 'an or of crossing + root-cover groups');
  assert.ok(!flat(query.where).some((c) => c[0] === 'related*'));
  // The root is the relation stored as a loop, not the one labelled `root`.
  const loops = clauses(query.where, 'relation').filter((c) => c[2].source === c[2].target);
  assert.equal(loops.length, 1);
  assert.equal(loops[0][2].value, undefined);
});

test('is_cyclic constant-folds to impossible; is_forest is fine', () => {
  assert.equal(compile('global { is_cyclic }').impossible, true);
  assert.equal(compile('global { is_forest }').impossible, false);
});

test('delta = 2 builds a precedes chain with one intermediate', () => {
  const { query } = compile('pattern { X[]; Y[]; delta(X,Y) = 2 }');
  const prec = clauses(query.where, 'precedes');
  assert.equal(prec.length, 2); // X -> t -> Y
});

test('cross-node X.lemma = Y.lemma uses a shared value variable', () => {
  const { query } = compile('with { X.lemma = Y.lemma }');
  const spans = clauses(query.where, 'span').filter((s) => s[2].layer === 'LEMMA');
  assert.equal(spans.length, 2);
  assert.deepEqual(spans[0][2].value, spans[1][2].value); // same {var: '?v..'}
  assert.ok(spans[0][2].value.var);
});

test('non-injective $ excludes a node from the != set', () => {
  const inj = compile('pattern { X[]; Y[]; Z[] }').query.where.filter((c) => c[0] === '!=').length;
  assert.equal(inj, 3); // X-Y, X-Z, Y-Z
  const withDollar = compile('pattern { X[]; Y[]; Z$[] }').query.where.filter(
    (c) => c[0] === '!=',
  ).length;
  assert.equal(withDollar, 1); // only X-Y
});

test('residue errors are GrewUnsupportedError', () => {
  const unsup = (src) => {
    try {
      compile(src);
      return null;
    } catch (e) {
      return e;
    }
  };
  assert.equal(unsup('pattern { X[]; Y[]; delta(X,Y) = 999 }').name, 'GrewUnsupportedError');
  assert.equal(unsup('pattern { X -[!deep]-> Y }').name, 'GrewUnsupportedError'); // non-numeric edge feature
  assert.equal(unsup('pattern { X[]; Y[]; X -[re"x"]->> Y }').name, 'GrewUnsupportedError'); // regex transitive label
  assert.equal(
    unsup('pattern { X[] } without { X.lemma <> Y.lemma }').name,
    'GrewUnsupportedError',
  );
});

test('missing layer in this project -> GrewUnsupportedError', () => {
  const noXpos = { ...LI, xposLayer: null };
  assert.throws(
    () => parseAndCompile('pattern { X [xpos=NN] }', noXpos),
    (e) => e.name === 'GrewUnsupportedError' && /xpos/.test(e.message),
  );
});

test('sent_id compiles to a sentence-metadata constraint, with no warning', () => {
  // The importer keeps `# sent_id` in sentence metadata, so the constraint
  // matches imported data and must not warn about it.
  const { query, warnings } = compile('global { sent_id = "x" }');
  assert.ok(!warnings.some((w) => /sent_id/.test(w)));
  assert.ok(
    query.where.some(
      (c) => c[0] === 'token' && c[1] === '?S' && c[2]?.metadata?.sent_id?.literal === 'x',
    ),
    `expected a sent_id metadata clause, got ${JSON.stringify(query.where)}`,
  );
});

// --- count by: the same pattern as a grouped aggregate -----------------------
//
// Grew answers this with `cluster`, which is in the unsupported residue, so a
// count re-runs the pattern with `return: {group, aggregates}` and the server
// does the counting. The hits are never fetched.

test('countBy groups by a node column and counts', () => {
  const pattern = 'pattern { V [upos=VERB]; S [upos=NOUN]; e: V -[nsubj]-> S }';
  const { query } = compile(pattern, {
    projectId: 'p',
    countBy: { node: 'S', field: 'lemma' },
  });
  assert.deepEqual(query.return, {
    group: ['?groupValue'],
    aggregates: [['count', '?S', '?n_V', '?n_S', '?e_e']],
  });
  // No `find`, no `orderBy`, no `limit`: nothing is fetched.
  assert.equal(query.find, undefined);
  assert.equal(query.orderBy, undefined);
  assert.equal(query.limit, undefined);
  assert.deepEqual(query.scope, { projectIds: ['p'] });
  // The grouped variable is bound to the field's own span.
  assert.deepEqual(query.where.at(-1), ['span', '?grp3', { value: { var: '?groupValue' } }]);
});

test('countBy over a named edge groups by its label', () => {
  const { query } = compile('pattern { e: H -> D }', {
    projectId: 'p',
    countBy: { node: 'e', field: 'label' },
  });
  // By layer as well: the enhanced layer stores the bare deprel, and an extra
  // `nsubj` is not the tree's. An edge that reads both graphs is bound through
  // a layer variable already, and is grouped by that one.
  assert.deepEqual(query.where.at(-1), ['relation', '?e_e', { value: { var: '?groupValue' } }]);
  const [value, layer] = query.return.group;
  assert.equal(value, '?groupValue');
  assert.ok(
    query.where.some((c) => c[0] === 'relation' && c[1] === '?e_e' && c[2]?.layer === layer),
    `the edge is bound through ${layer}`,
  );
});

test('countBy names what the pattern offers, and refuses what it does not', () => {
  const pattern = 'pattern { V [upos=VERB]; S []; e: V -[nsubj]-> S }';
  const compiled = compile(pattern, { projectId: 'p' });
  assert.deepEqual(compiled.nodes, ['S', 'V']);
  assert.deepEqual(compiled.edges, ['e']);

  assert.throws(
    () => compile(pattern, { projectId: 'p', countBy: { node: 'Z', field: 'upos' } }),
    /no node named Z/,
  );
  assert.throws(
    () => compile(pattern, { projectId: 'p', countBy: { node: 'zz', field: 'label' } }),
    /no edge named zz/,
  );
});

test('countBy refuses FORM rather than answering it wrongly', () => {
  // A word's form is the Form span when it has one and the token's own text
  // otherwise, and a query cannot express "one or the other". Counting the
  // spans alone would silently miss every ordinary word.
  assert.throws(
    () =>
      compile('pattern { W [] }', {
        projectId: 'p',
        countBy: { node: 'W', field: 'form' },
      }),
    /not supported/,
  );
});

test('a column feature is present only when its span carries a value', () => {
  // The Lemma layer holds a null-valued span on every word a dependency
  // relation touches, whatever the LEMMA column said, because relations hang
  // off lemma spans. Testing existence alone made `[!lemma]` match nothing on
  // an unlemmatized treebank and `[lemma]` match every headed word, while the
  // local rewrite matcher read the same span as undefined.
  const absent = compile('pattern { X [!lemma] }');
  const negated = flat(absent.query.where).filter((c) => c[0] === 'not');
  assert.equal(negated.length, 1);
  const inner = negated[0].slice(1).find((c) => c[0] === 'span');
  assert.deepEqual(inner[2], { layer: 'LEMMA', value: { regex: '.' } });

  const present = compile('pattern { X [lemma] }');
  const spans = clauses(present.query.where, 'span').filter((c) => c[2].layer === 'LEMMA');
  assert.equal(spans.length, 1);
  assert.deepEqual(spans[0][2], { layer: 'LEMMA', value: { regex: '.' } });

  // An explicit value still constrains on that value, not on "any".
  const exact = compile('pattern { X [lemma="dog"] }');
  const one = clauses(exact.query.where, 'span').filter((c) => c[2].layer === 'LEMMA');
  assert.deepEqual(one[0][2].value, 'dog');
});

// Core's query limits, read from GET /info (`client.server.limits()`), never
// copied here: with them the compiler refuses in its own words before sending,
// without them it sends and core's refusal speaks.
const alternatives = (n) =>
  `pattern { ${Array.from({ length: n }, (_, i) => `N${i} [upos=NOUN]|[upos=VERB]`).join('; ')} }`;
const refusal = (src, opts) => {
  try {
    compile(src, opts);
  } catch (e) {
    return e;
  }
  return null;
};

test('the branch limit is the one core publishes', () => {
  const limits = { queryBranches: 128 };
  assert.equal(refusal(alternatives(7), { limits }), null); // 128 branches
  const e = refusal(alternatives(8), { limits }); // 256
  assert.equal(e?.feature, 'branch-explosion');
  assert.match(e.message, /256 > 128/);
  assert.equal(
    refusal(alternatives(3), { limits: { queryBranches: 4 } })?.feature,
    'branch-explosion',
  );
  assert.equal(refusal(alternatives(8)), null);
});

test('the nesting limit is the one core publishes', () => {
  const src = 'pattern { X [upos=VERB] | [upos=ADJ] }';
  assert.equal(refusal(src, { limits: { queryClauseDepth: 1 } }), null);
  assert.equal(refusal(src, { limits: { queryClauseDepth: 0 } })?.feature, 'nesting-too-deep');
  assert.equal(refusal(src), null);
});

test('a value typed decomposed is excluded as the composed one the server stores', () => {
  const query = (src) => JSON.stringify(compile(src).query);
  for (const src of [
    'pattern { X [lemma<>"é"] }',
    'pattern { X [Typo<>"é"] }',
    'pattern { X -[^"obl:é"]-> Y }',
    'global { genre <> "é" }',
  ])
    assert.equal(query(src.normalize('NFD')), query(src));
});

test('`key = *` asks for the metadata key, and not for any sentence', () => {
  const { query } = compile('global { genre = * }');
  assert.deepEqual(query.where, [
    ['token', '?S', { layer: 'SENT' }],
    ['token', '?S', { metadata: { genre: { regex: '^' } } }],
  ]);
});

test('a regex over a metadata key leaves out a comment with no value', () => {
  assert.deepEqual(compile('global { checked = re".*" }').query.where.at(-1), [
    'not',
    ['token', '?S', { metadata: { checked: true } }],
  ]);
});

test('`!key` asks for the sentences without the metadata key', () => {
  assert.deepEqual(compile('global { !genre }').query.where.at(-1), [
    'not',
    ['token', '?S', { metadata: { genre: { regex: '^' } } }],
  ]);
});

test('a `with` finds nothing of its own: its names are left out of the match', () => {
  const { query, nodes, edges } = compile('pattern { V [upos=VERB] } with { e: V -[obj]-> X }');
  assert.deepEqual(query.find, ['?S', '?n_V']);
  assert.deepEqual([nodes, edges], [['V'], []]);
  // The block's own node is a word of the sentence other than V.
  assert.deepEqual(
    clauses(query.where, 'within').map((c) => c[1]),
    ['?n_V', '?w1_n_X'],
  );
  assert.deepEqual(notEquals(query.where), [['!=', '?w1_n_X', '?n_V']]);
  assert.equal(clauses(query.where, 'relation')[0][1], '?w1_e_e');
});

test('two `with` blocks that use one name ask for two words, which may be one', () => {
  const { query } = compile(
    'pattern { V [upos=VERB] } with { V -[nsubj]-> X } with { V -[obj]-> X }',
  );
  assert.deepEqual(notEquals(query.where), [
    ['!=', '?w1_n_X', '?n_V'],
    ['!=', '?w2_n_X', '?n_V'],
  ]);
});

test('a `with` may ask of the nodes and the edges the pattern names', () => {
  const { query } = compile(
    'pattern { e: V -> N } with { e: * -[obj]-> * } with { N [upos=NOUN] }',
  );
  assert.deepEqual(query.find, ['?S', '?n_V', '?n_N', '?e_e']);
  assert.deepEqual(
    clauses(query.where, 'relation').map((c) => c[1]),
    ['?e_e', '?e_e'],
  );
  assert.deepEqual(clauses(query.where, 'span').at(-1)[2], { layer: 'UPOS', value: 'NOUN' });
  assert.deepEqual(clauses(query.where, 'covers').at(-1)[2], '?n_N');
});

test('a `with` crosses the edges it names itself, or one of them and one of the pattern', () => {
  for (const src of [
    'pattern { X [upos=VERB] } with { e: A -> B; f: C -> D; e >< f }',
    'pattern { e: X -> Y } with { f: C -> D; e >< f }',
  ])
    assert.equal(clauses(compile(src).query.where, 'or').at(-1).length, 9, src);
});

// Loose in the sentence, the words of several blocks would be tried together.
test('a `with` whose words no edge ties to the pattern is asked on its own', () => {
  const asked = (withs) =>
    compile(`pattern { e: V -> N } ${withs}`).query.where.filter(
      (c) => c[0] === 'not' && !isCheck(c),
    );
  // An own word an edge leads to is only checked to be in the sentence.
  const isCheck = ([, inner]) => inner.length === 2 && inner[1][0] === 'within';
  assert.ok(
    compile('pattern { V [] } with { V -> X }').query.where.some(
      (c) => c[0] === 'not' && isCheck(c),
    ),
  );
  const loose = asked('with { X [upos=NOUN] } with { X [upos=DET] }');
  assert.deepEqual(
    loose.map(([, inner]) => inner[0]),
    ['not', 'not'],
  );
  assert.deepEqual(notEquals(loose[1][1]), [
    ['!=', '?w2_n_X', '?n_V'],
    ['!=', '?w2_n_X', '?n_N'],
  ]);
  for (const block of [
    'X << V',
    'X ->> V',
    'V -> X; Y []',
    '* -[obj]-> *',
    'X -> Y',
    'A -> B; f: C -> D',
  ])
    assert.equal(asked(`with { ${block} }`).length, 1, block);
  for (const block of [
    'V [lemma="be"]',
    'V << N',
    'Y -> X; X -> V',
    '* -> V',
    'e: * -[obj]-> *',
    '',
  ])
    assert.equal(asked(`with { ${block} }`).length, 0, block);
  // These two comparisons cannot stand in a `not`.
  for (const block of ['X.lemma <> V.lemma', 'X.Number = V.Number'])
    assert.equal(asked(`with { ${block} }`).length, 0, block);
});

test('a request that is a `with` alone finds sentences', () => {
  assert.deepEqual(compile('with { X.lemma = Y.lemma }').query.find, ['?S']);
});

test('a `$` in a filter block is of that block, unless the node is of the pattern', () => {
  const unlike = (src) => notEquals(flat(compile(src).query.where)).length;
  // Y of the second block is another word than X, and Y$ of the first need not be.
  assert.equal(unlike('pattern { X [upos] } with { Y$ [upos] } with { Y [upos] }'), 1);
  assert.equal(unlike('pattern { X [upos] } without { Y$ [upos] } without { Y [upos] }'), 1);
  assert.equal(unlike('pattern { X [upos] } with { X$ [upos]; Y [upos] }'), 0);
});

test('only the nodes of the pattern can be counted by', () => {
  assert.throws(
    () =>
      compile('pattern { V [upos=VERB] } with { V -> X }', {
        countBy: { node: 'X', field: 'upos' },
      }),
    (e) => e.feature === 'count-by',
  );
});

test('`key <> value` asks for the key and for none of the values', () => {
  const asked = (src) => compile(src).query.where.slice(1);
  const some = ['token', '?S', { metadata: { checked: { regex: '^' } } }];
  const not = (literal) => ['not', ['token', '?S', { metadata: { checked: { literal } } }]];
  assert.deepEqual(asked('global { checked <> "1" }'), [some, not('1')]);
  assert.deepEqual(asked('global { checked <> "1"|"?x" }'), [some, not(['1', '?x'])]);
});
