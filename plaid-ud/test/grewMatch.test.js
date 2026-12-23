import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConlluDocument } from '../src/domain/ConlluDocument.js';
import { rawDocFromConllu } from './helpers/rawDoc.js';
import { parse, parseGrs } from '../src/grew/parser.js';
import { graphFromSentence, liveNodes } from '../src/grew/rewrite/graph.js';
import { findMatches, firstMatch, isProjective } from '../src/grew/rewrite/match.js';

const liveWords = (g) => liveNodes(g).filter((n) => !n.anchor);

// "the dog saw a cat" with a passive-ish subtype and a projective tree, plus a
// second, non-projective sentence.
const CONLLU = [
  '# text = the dog saw a cat',
  '# sent_id = s1',
  '1\tthe\tthe\tDET\t_\tDefinite=Def|PronType=Art\t2\tdet\t_\t_',
  '2\tdog\tdog\tNOUN\tNN\tNumber=Sing\t3\tnsubj:pass\t_\t_',
  '3\tsaw\tsee\tVERB\tVBD\tTense=Past\t0\troot\t_\t_',
  '4\ta\ta\tDET\t_\tDefinite=Ind\t5\tdet\t_\t_',
  '5\tcat\tcat\tNOUN\tNN\tNumber=Sing\t3\tobj\t_\t_',
  '',
  '# text = a hearing is scheduled today',
  '# sent_id = s2',
  '1\ta\ta\tDET\t_\t_\t2\tdet\t_\t_',
  '2\thearing\thearing\tNOUN\t_\t_\t4\tnsubj\t_\t_',
  '3\tis\tbe\tAUX\t_\t_\t4\taux\t_\t_',
  '4\tscheduled\tschedule\tVERB\t_\t_\t0\troot\t_\t_',
  '5\ttoday\ttoday\tNOUN\t_\t_\t2\tnmod\t_\t_',
  '',
  '# text = x y',
  '1\tx\tx\tNOUN\t_\t_\t2\tobl\t_\t_',
  '2\ty\ty\tVERB\t_\t_\t3\tadvmod\t_\t_',
].join('\n');

const doc = new ConlluDocument({ raw: rawDocFromConllu(CONLLU) });
const g1 = graphFromSentence(doc.sentences[0]);
const g2 = graphFromSentence(doc.sentences[1]);
const forms = (g, m, ...vars) => vars.map((v) => g.nodes.get(m.nodes.get(v)).form);
const all = (g, src) => findMatches(parse(src), g);

test('graph: nodes carry columns, FEATS, span ids; edges resolve to nodes', () => {
  // The anchor comes first, at position 0, as in Grew.
  assert.deepEqual(
    g1.order.map((id) => g1.nodes.get(id).form),
    ['__0__', 'the', 'dog', 'saw', 'a', 'cat'],
  );
  assert.deepEqual(
    liveWords(g1).map((n) => n.form),
    ['the', 'dog', 'saw', 'a', 'cat'],
  );
  const dog = g1.nodes.get(g1.order[2]);
  assert.equal(dog.lemma, 'dog');
  assert.equal(dog.upos, 'NOUN');
  assert.equal(dog.xpos, 'NN');
  assert.equal(dog.feats.get('Number'), 'Sing');
  assert.ok(dog.spanIds.upos && dog.spanIds.features.get('Number'));
  const edges = [...g1.edges.values()].map(
    (e) => `${g1.nodes.get(e.src).form}-${e.label}->${g1.nodes.get(e.tgt).form}`,
  );
  assert.deepEqual(
    edges.sort(),
    ['cat-det->a', 'dog-det->the', 'saw-nsubj:pass->dog', 'saw-obj->cat', '__0__-root->saw'].sort(),
  );
  assert.equal(g1.sentence.metadata.sent_id, 's1');
});

test('node features: literal, list, regex, defined, undefined, not-equal', () => {
  assert.equal(all(g1, 'pattern { X [upos=DET] }').length, 2);
  assert.equal(all(g1, 'pattern { X [upos=DET|NOUN] }').length, 4);
  assert.equal(all(g1, 'pattern { X [lemma=re"^s"] }').length, 1);
  assert.equal(all(g1, 'pattern { X [lemma=/^S/i] }').length, 1);
  assert.equal(all(g1, 'pattern { X [xpos] }').length, 3);
  assert.equal(all(g1, 'pattern { X [!xpos] }').length, 3); // the anchor too
  assert.equal(all(g1, 'pattern { X [] }').length, 6);
  assert.equal(all(g1, 'pattern { X [form="__0__"] }').length, 1);
  assert.equal(all(g1, 'pattern { X [Number=Sing] }').length, 2);
  assert.equal(all(g1, 'pattern { X [Number<>Plur] }').length, 2);
  assert.equal(all(g1, 'pattern { X [upos<>NOUN] }').length, 3);
  assert.equal(all(g1, 'pattern { X [form="dog"] }').length, 1);
  assert.equal(all(g1, 'pattern { X [upos=NOUN] | [upos=VERB] }').length, 3);
  assert.equal(all(g1, 'pattern { X []; X.upos = VERB }').length, 1);
});

test('edges: exact label, list, negation, regex, subtype prefix, wildcards, named', () => {
  assert.equal(all(g1, 'pattern { X -[nsubj]-> Y }').length, 0); // exact
  assert.equal(all(g1, 'pattern { X -[1=nsubj]-> Y }').length, 1); // main type
  assert.equal(all(g1, 'pattern { X -[1=nsubj, 2=pass]-> Y }').length, 1);
  assert.equal(all(g1, 'pattern { X -[det|obj]-> Y }').length, 3);
  assert.equal(all(g1, 'pattern { X -[^det]-> Y }').length, 3); // nsubj:pass, obj, root (from the anchor)
  assert.equal(all(g1, 'pattern { X -[re"^n"]-> Y }').length, 1);
  assert.equal(all(g1, 'pattern { X [upos=VERB]; X -> * }').length, 2);
  assert.equal(all(g1, 'pattern { X []; * -[root]-> X }').length, 1);
  assert.equal(all(g1, 'pattern { R [form="__0__"]; R -[root]-> X }').length, 1);
  const [m] = all(g1, 'pattern { e: X -[obj]-> Y }');
  assert.ok(g1.edges.get(m.edges.get('e')).label === 'obj');
  assert.deepEqual(forms(g1, m, 'X', 'Y'), ['saw', 'cat']);
});

test('injective by default, $ relaxes it', () => {
  assert.equal(all(g1, 'pattern { X [upos=VERB]; Y [upos=VERB] }').length, 0);
  assert.equal(all(g1, 'pattern { X [upos=VERB]; Y$ [upos=VERB] }').length, 1);
});

test('order, distance, dominance, feature comparison', () => {
  assert.equal(all(g1, 'pattern { D [upos=DET]; N [upos=NOUN]; D < N }').length, 2);
  assert.equal(all(g1, 'pattern { D [upos=DET]; N [upos=NOUN]; N > D }').length, 2);
  assert.equal(all(g1, 'pattern { X [upos=DET]; Y [upos=NOUN]; X >> Y }').length, 1); // a >> dog
  assert.equal(all(g1, 'pattern { X [upos=DET]; Y [upos=NOUN]; Y << X }').length, 1); // dog << a
  assert.equal(all(g1, 'pattern { X [form="the"]; Y []; delta(X,Y) = 2 }').length, 1);
  assert.equal(all(g1, 'pattern { X [form="saw"]; Y []; length(X,Y) <= 1 }').length, 2);
  assert.equal(all(g1, 'pattern { V [upos=VERB]; X []; V ->> X }').length, 4);
  assert.equal(all(g1, 'pattern { V [upos=VERB]; X []; V -[det]->> X }').length, 0);
  assert.equal(all(g1, 'pattern { V [upos=VERB]; X []; V -[obj|det]->> X }').length, 2);
  assert.equal(all(g1, 'pattern { X [upos=DET]; Y [upos=DET]; X.upos = Y.upos }').length, 2);
  assert.equal(all(g1, 'pattern { X [upos=NOUN]; Y [upos=NOUN]; X.lemma <> Y.lemma }').length, 2);
});

test('without blocks, with local nodes and named outer edges', () => {
  assert.equal(all(g1, 'pattern { V [upos=VERB] } without { V -[obj]-> * }').length, 0);
  assert.equal(all(g1, 'pattern { N [upos=NOUN] } without { N -[det]-> D }').length, 0);
  assert.equal(
    all(g1, 'pattern { N [upos=NOUN] } without { N -[det]-> D; D [Definite=Ind] }').length,
    1,
  );
  assert.equal(all(g1, 'pattern { e: V -[obj]-> N } without { V -[nsubj]-> * }').length, 1);
});

// "the dog saw a cat": saw has the dependents dog and cat.
test('a `with` keeps the matches it holds of, once each, and adds nothing to them', () => {
  const one = all(g1, 'pattern { V [upos=VERB] } with { V -> X }');
  assert.deepEqual(
    one.map((m) => [...m.nodes.keys()]),
    [['V']],
  );
  assert.equal(all(g1, 'pattern { V [upos=VERB] } with { V -[iobj]-> X }').length, 0);
  assert.equal(all(g1, 'pattern { N [upos=NOUN] } with { N -[det]-> D }').length, 2);
  assert.equal(
    all(g1, 'pattern { N [upos=NOUN] } with { N -[det]-> D; D [Definite=Ind] }').length,
    1,
  );
});

test('each `with` stands on its own, and a name may be used again', () => {
  const src = 'pattern { V [upos=VERB] } with { V -[1=nsubj]-> X } with { V -[obj]-> X }';
  assert.equal(all(g1, src).length, 1);
  // In one block X is one word, and in the pattern too.
  assert.equal(
    all(g1, 'pattern { V [upos=VERB] } with { V -[1=nsubj]-> X; V -[obj]-> X }').length,
    0,
  );
  assert.equal(
    all(g1, 'pattern { V [upos=VERB]; X [] } with { V -[1=nsubj]-> X } with { V -[obj]-> X }')
      .length,
    0,
  );
  // So it is of a `with` and a `without`.
  assert.equal(
    all(g1, 'pattern { V [upos=VERB] } with { V -[obj]-> X } without { V -[iobj]-> X }').length,
    1,
  );
});

test("a node of a `with` is another word than the pattern's, unless it has a `$`", () => {
  assert.equal(all(g1, 'pattern { V [upos=VERB] } with { X [upos=VERB] }').length, 0);
  assert.equal(all(g1, 'pattern { V [upos=VERB] } with { X$ [upos=VERB] }').length, 1);
  // The `$` of one block says nothing of another.
  assert.equal(
    all(g1, 'pattern { V [upos=VERB] } with { X$ [upos=VERB] } with { X [upos=VERB] }').length,
    0,
  );
});

test('a `with` that names an edge of the pattern asks of that edge', () => {
  const src = 'pattern { V [upos=VERB]; e: V -> N } with { e: * -[obj]-> * }';
  const [m, ...more] = all(g1, src);
  assert.equal(more.length, 0);
  assert.deepEqual(forms(g1, m, 'N'), ['cat']);
  assert.deepEqual(
    [...m.edges.keys()].filter((k) => typeof k === 'string'),
    ['e'],
  );
});

test('a request that is a `with` alone matches a sentence once', () => {
  const ms = all(g1, 'with { X [upos=DET] }');
  assert.deepEqual(
    ms.map((m) => m.nodes.size),
    [0],
  );
  assert.equal(all(g1, 'with { X [upos=INTJ] }').length, 0);
});

test('matches are deterministic and in linear order', () => {
  const ms = all(g1, 'pattern { X [upos=DET]; Y []; X < Y }');
  assert.deepEqual(
    ms.map((m) => forms(g1, m, 'X', 'Y')),
    [
      ['the', 'dog'],
      ['a', 'cat'],
    ],
  );
  assert.deepEqual(forms(g1, firstMatch(parse('pattern { X [upos=NOUN] }'), g1), 'X'), ['dog']);
});

test('global block: projectivity, tree flags, and sentence metadata', () => {
  assert.equal(isProjective(g1), true);
  assert.equal(isProjective(g2), false);
  assert.equal(all(g1, 'pattern { X [upos=VERB] } global { is_projective }').length, 1);
  assert.equal(all(g2, 'pattern { X [upos=VERB] } global { is_projective }').length, 0);
  assert.equal(all(g2, 'pattern { X [upos=VERB] } global { is_not_projective }').length, 1);
  assert.equal(all(g1, 'pattern { X [upos=VERB] } global { is_forest; is_not_cyclic }').length, 1);
  assert.equal(all(g1, 'pattern { X [upos=VERB] } global { is_cyclic }').length, 0);
  assert.equal(all(g1, 'pattern { X [upos=VERB] } global { sent_id = "s1" }').length, 1);
  assert.equal(all(g1, 'pattern { X [upos=VERB] } global { sent_id <> "s1" }').length, 0);
  assert.equal(all(g1, 'pattern { X [upos=VERB] } global { text = re".*dog.*" }').length, 1);
  assert.equal(all(g1, 'pattern { X [upos=VERB] } global { !newpar }').length, 1);
  // Each sentence but the last ends in the line break before the next.
  assert.equal(all(g1, 'global { text = "the dog saw a cat" }').length, 1);
  assert.equal(all(g1, 'global { text <> "the dog saw a cat" }').length, 0);
  // A dangling head (3 has no node) drops that relation: y is then a root.
  const g3 = graphFromSentence(doc.sentences[2]);
  assert.equal(all(g3, 'pattern { X [upos] } global { is_forest }').length, 2);
  assert.equal(all(g3, 'pattern { X [] } global { is_not_forest }').length, 0);
});

// As the search reads it, which looks for crossing arcs and for an
// arc over the root word (compile.js).
test('a word with no head does not make a sentence non-projective', () => {
  const sentence = (heads) =>
    graphFromSentence(
      new ConlluDocument({
        raw: rawDocFromConllu(
          heads
            .map((h, i) => {
              const rel = h === '_' ? '_' : h === 0 ? 'root' : 'dep';
              return `${i + 1}\tw${i + 1}\tw${i + 1}\tNOUN\t_\t_\t${h}\t${rel}\t_\t_`;
            })
            .join('\n'),
        ),
      }).sentences[0],
    );
  const is = (heads) => {
    const g = sentence(heads);
    const yes = all(g, 'global { is_projective }').length;
    assert.equal(all(g, 'global { is_not_projective }').length, 1 - yes);
    return yes === 1;
  };
  // "big uh dog": big under dog, uh with no head.
  assert.equal(is([3, '_', 0]), true);
  // The word with no head has a dependent of its own under the arc.
  assert.equal(is([4, '_', 2, 0]), true);
  // Its dependent lies outside the arc, so two arcs cross.
  assert.equal(is([3, '_', 0, 2]), false);
  // An arc over the root word.
  assert.equal(is([3, 0, 2]), false);
});

test('edge crossing', () => {
  // s2: nsubj scheduled->hearing spans "is"; nmod hearing->today spans "is scheduled": they cross? No: nested.
  assert.equal(all(g2, 'pattern { e1: X -[nsubj]-> Y; e2: Y -[nmod]-> Z; e1 >< e2 }').length, 0);
  // det a<-hearing and aux is<-scheduled: [1,2] vs [3,4], disjoint, no crossing.
  assert.equal(all(g2, 'pattern { e1: X -[det]-> Y; e2: Z -[aux]-> W; e1 >< e2 }').length, 0);
  // nsubj (2,4) and nmod (2,5)? share an endpoint: not interleaved.
  // nmod hearing(2)->today(5) vs aux scheduled(4)->is(3): [2,5] contains [3,4], no. Make one: root loop excluded.
  const g = graphFromSentence(doc.sentences[1]);
  // Add a synthetic edge is(3)->today(5)? Instead cross nmod(2,5) with an edge (3,?)…: aux (4,3) and nsubj (4,2): [3,4] vs [2,4] share 4.
  assert.equal(all(g, 'pattern { e1: X -[nmod]-> Y; e2: Z -[aux]-> W; e1 >< e2 }').length, 0);
});

// Each edge clause asks for an edge of its own accord, as the search has it.
test('one edge answers two clauses, in either order and named or not', () => {
  const forEach = (src) =>
    all(g1, src).map((m) => forms(g1, m, ...[...m.nodes.keys()].sort()).join(' '));
  const expected = ['saw cat'];
  assert.deepEqual(forEach('pattern { X -> Y; X -[obj]-> Y }'), expected);
  assert.deepEqual(forEach('pattern { X -[obj]-> Y; X -> Y }'), expected);
  assert.deepEqual(forEach('pattern { e: X -[obj]-> Y; X -> Y }'), expected);
  assert.deepEqual(forEach('pattern { X -> Y; e: X -[obj]-> Y }'), expected);
  assert.deepEqual(forEach('pattern { * -[root]-> X; * -> X }'), ['saw']);
});

test('clauses that give one name speak of one edge', () => {
  assert.equal(all(g1, 'pattern { e: X -> Y; e: X -[obj]-> Y }').length, 1);
  assert.equal(all(g1, 'pattern { e: X -> Y; e: X -[obj]-> Z }').length, 0);
  // Every match but the one whose own edge is the obj.
  const edges = all(g1, 'pattern { e: X -> Y }').length;
  assert.equal(all(g1, 'pattern { e: X -> Y } without { e: * -[obj]-> * }').length, edges - 1);
});

// Everything stored is composed, so a value typed decomposed is the same value.
test('a value, a label and a lexicon typed decomposed are the composed ones', () => {
  const g = graphFromSentence(
    new ConlluDocument({
      raw: rawDocFromConllu(
        ['1\tété\tété\tNOUN\t_\t_\t2\tobl:été\t_\t_', '2\ty\ty\tVERB\t_\t_\t0\troot\t_\t_'].join(
          '\n',
        ),
      ),
    }).sentences[0],
  );
  const typed = (src) => all(g, src.normalize('NFD')).length;
  assert.equal(typed('pattern { X [lemma="été"] }'), 1);
  assert.equal(typed('pattern { X [lemma<>"été"] }'), 1);
  assert.equal(typed('pattern { X -["obl:été"]-> Y }'), 1);
  assert.equal(typed('pattern { X [upos]; X -[^"obl:été"]-> Y }'), 0);
  const { rules } = parseGrs(
    'pattern { X [lemma=lex.w] } commands { X.upos = PROPN }\n#BEGIN lex\nw\nété\n#END'.normalize(
      'NFD',
    ),
  );
  assert.equal(findMatches(rules[0], g).length, 1);
});

test('what no rule may ask is refused, whether or not a sentence gets to it', () => {
  // No word is a CCONJ, so nothing here ever reaches the second clause.
  const refused = (clause, feature) => {
    for (const src of [
      `pattern { X [upos=CCONJ]; ${clause} }`,
      `pattern { X [] } without { X [upos=CCONJ]; ${clause} }`,
    ])
      assert.throws(
        () => all(g1, src),
        (e) => e.name === 'GrewUnsupportedError' && e.feature === feature,
        src,
      );
  };
  refused('X -[a=b]-> Y', 'edge-feature');
  refused('X ->> *', 'dominates-wildcard');
  refused('X -[^a]->> Y', 'dominates-label');
  refused('X -[obj|E:obj]->> Y', 'dominates-mixed');
});

test('the root word is the one with no head word, whatever the labels say', () => {
  const projective = (...rows) =>
    all(
      graphFromSentence(
        new ConlluDocument({
          raw: rawDocFromConllu(
            rows
              .map(([h, rel], i) => `${i + 1}\tw${i}\tw${i}\tNOUN\t_\t_\t${h}\t${rel}\t_\t_`)
              .join('\n'),
          ),
        }).sentences[0],
      ),
      'global { is_projective }',
    ).length === 1;
  // An arc over the root word, which is labelled `obj`.
  assert.equal(projective([3, 'dep'], [0, 'obj'], [2, 'dep']), false);
  // An arc over a word that is labelled `root` and hangs from another.
  assert.equal(projective([3, 'dep'], [3, 'root'], [0, 'root']), true);
});

test('a comment with no value is there, and holds no text', () => {
  const g = graphFromSentence(
    new ConlluDocument({
      raw: rawDocFromConllu('# checked\n1\ta\ta\tDET\t_\t_\t0\troot\t_\t_'),
    }).sentences[0],
  );
  assert.equal(all(g, 'global { checked = * }').length, 1);
  assert.equal(all(g, 'global { checked = "true" }').length, 0);
  assert.equal(all(g, 'global { checked = re"t" }').length, 0);
  assert.equal(all(g, 'global { checked <> "x" }').length, 1);
  assert.equal(all(g, 'global { checked <> "1" }').length, 1);
});

test('a feature a word has twice holds both its values', () => {
  const g = graphFromSentence(
    new ConlluDocument({
      raw: rawDocFromConllu(
        [
          '1\ta\ta\tDET\t_\tCase=Acc|Case=Nom\t2\tdet\t_\t_',
          '2\tb\tb\tNOUN\t_\tCase=Acc\t0\troot\t_\t_',
        ].join('\n'),
      ),
    }).sentences[0],
  );
  const words = (src) => all(g, src).map((m) => forms(g, m, 'X')[0]);
  assert.deepEqual(words('pattern { X [Case=Acc] }'), ['a', 'b']);
  assert.deepEqual(words('pattern { X [Case=Nom] }'), ['a']);
  assert.deepEqual(words('pattern { X [Case=re"^A"] }'), ['a', 'b']);
  assert.deepEqual(words('pattern { X [Case<>Acc] }'), ['a']);
  assert.deepEqual(words('pattern { X [FEATS="Case=Acc"] }'), ['a', 'b']);
  assert.deepEqual(words('pattern { X [upos, !Case] }'), []);
  assert.equal(all(g, 'pattern { X [upos=DET]; Y [upos=NOUN]; X.Case = Y.Case }').length, 1);
  assert.equal(all(g, 'pattern { X [upos=DET]; Y [upos=NOUN]; X.Case <> Y.Case }').length, 1);
});
