// Random treebanks and random Grew patterns for grew-agree.spec.js.
//
// Everything is drawn from a seed, never from Math.random or the clock, so a
// seed and a number name one pattern and one treebank for good. A change to
// this file moves what a seed gives, which is why a bug found is kept as the
// pattern and the tree themselves (cases.js) and not as its seed.
//
// A pattern is a plain object of clauses, written out as Grew text by
// `patternText`. The plain matcher (plainMatcher.js) reads the object and never
// the text, so it depends on neither the app's parser nor its reading.

export function random(...seeds) {
  let a = 0x9e3779b9;
  for (const s of seeds) a = Math.imul(a ^ (s + 0x6d2b79f5), 0x85ebca6b) ^ (a >>> 13);
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  next();
  const int = (n) => Math.floor(next() * n);
  return {
    int,
    chance: (p) => next() < p,
    pick: (list) => list[int(list.length)],
    // One of [weight, value] pairs.
    weighted(pairs) {
      let x = next() * pairs.reduce((sum, [w]) => sum + w, 0);
      for (const [w, value] of pairs) {
        x -= w;
        if (x < 0) return value;
      }
      return pairs[pairs.length - 1][1];
    },
  };
}

// --- trees ---

const WORDS = [
  'dog',
  'be',
  'See',
  'été',
  'e\u0301te\u0301', // the same word, decomposed
  'عرب',
  '😀',
  'pʰá',
  'дом',
  '?',
  '"',
  '\\',
  'a.b',
  'x|y',
];
const UPOS = ['NOUN', 'VERB', 'ADJ', 'DET'];
const XPOS = ['NN', 'VB', '.', 'NOUN'];
const FEATS = {
  Number: ['Sing', 'Plur'],
  Case: ['Nom', 'Acc', 'Acc,Dat'],
  Tense: ['Past', 'Pres'],
  Typo: ['Yes', 'Été'],
};
const DEPRELS = ['nsubj', 'nsubj:pass', 'obj', 'obl', 'obl:été', 'det', 'pass'];
const GENRES = ['news', '?x', 'a b'];
const NO_VALUE = true; // a comment that is a name alone, `# genre`

// A sentence: `words` with 1-based heads (0 the root, null no head), `deps`
// (its DEPS column as [head, label] pairs, null for `_`), `spans` the first
// words of two-word tokens, `emptyAfter` the words an empty node follows. A
// feature given twice has a list of its values. `oddRoots` is how often a root
// has another label than `root`.
export function randomTree(r, oddRoots = 0.04) {
  const n = r.weighted([
    [2, 1],
    [2, 2],
    [3, 3],
    [3, 4],
    [2, 5],
    [1, 6],
    [1, 7],
    [1, 8],
  ]);
  const words = [];
  for (let i = 1; i <= n; i += 1) {
    const form = r.pick(WORDS);
    const word = {
      form,
      lemma: r.chance(0.12) ? undefined : r.chance(0.6) ? form : r.pick(WORDS),
      upos: r.chance(0.08) ? undefined : r.pick(UPOS),
      xpos: r.chance(0.3) ? undefined : r.pick(XPOS),
      feats: {},
      head: null,
      deprel: undefined,
      deps: null,
    };
    for (const name of Object.keys(FEATS))
      if (r.chance(0.35))
        word.feats[name] = r.chance(0.1) ? FEATS[name].slice(0, 2) : r.pick(FEATS[name]);
    words.push(word);
  }
  // Words join the tree in a random order, each under one already in it, so
  // there is no cycle (the app holds none). A few stay outside with no head,
  // and a few are roots of their own.
  const waiting = words.map((_, i) => i + 1);
  const joined = [];
  while (waiting.length) {
    const [i] = waiting.splice(r.int(waiting.length), 1);
    const word = words[i - 1];
    if (joined.length && r.chance(0.1)) {
      // No head, though a word may still come to hang from it.
    } else if (!joined.length || r.chance(0.06)) {
      word.head = 0;
      word.deprel = r.chance(oddRoots) ? r.pick(DEPRELS) : 'root';
    } else {
      word.head = r.pick(joined);
      word.deprel = r.chance(0.02) ? 'root' : r.pick(DEPRELS);
    }
    joined.push(i);
  }
  const emptyAfter = r.chance(0.12) ? [1 + r.int(n)] : [];
  if (r.chance(0.4)) {
    words.forEach((word, k) => {
      const i = k + 1;
      const deps = [];
      // The tree's own edge, or another label, or nothing for it.
      if (word.head !== null && r.chance(0.9))
        deps.push([word.head, r.chance(0.12) ? r.pick(DEPRELS) : word.deprel]);
      if (r.chance(0.3)) {
        const head = r.int(n + 1);
        if (head !== i) deps.push([head, head === 0 ? 'root' : r.pick(DEPRELS)]);
      }
      if (emptyAfter.length && r.chance(0.2)) deps.push([`${emptyAfter[0]}.1`, r.pick(DEPRELS)]);
      if (deps.length) word.deps = deps;
    });
  }
  const spans = [];
  for (let i = 1; i < n; i += 1) {
    if (r.chance(0.12)) {
      spans.push(i);
      i += 1;
    }
  }
  const genre = r.weighted([
    [7, r.pick(GENRES)],
    [1, NO_VALUE],
    [2, undefined],
  ]);
  return { genre, words, spans, emptyAfter };
}

export const treeText = (tree) => {
  const out = [];
  for (let i = 1; i <= tree.words.length; i += 1) {
    out.push(tree.spans.includes(i) ? `du${i}` : tree.words[i - 1].form);
    if (tree.spans.includes(i)) i += 1;
  }
  return out.join(' ');
};

export function treeConllu(tree, id) {
  const lines = [`# sent_id = ${id}`, `# text = ${treeText(tree)}`];
  if (tree.genre) lines.push(tree.genre === NO_VALUE ? '# genre' : `# genre = ${tree.genre}`);
  const blank = Array(8).fill('_');
  tree.words.forEach((w, k) => {
    const i = k + 1;
    if (tree.spans.includes(i)) lines.push([`${i}-${i + 1}`, `du${i}`, ...blank].join('\t'));
    const feats = Object.entries(w.feats).flatMap(([key, values]) =>
      [values].flat().map((value) => `${key}=${value}`),
    );
    const deps = (w.deps || []).map(([head, label]) => `${head}:${label}`);
    lines.push(
      [
        i,
        w.form,
        w.lemma ?? '_',
        w.upos ?? '_',
        w.xpos ?? '_',
        feats.join('|') || '_',
        w.head ?? '_',
        w.deprel ?? '_',
        deps.join('|') || '_',
        '_',
      ].join('\t'),
    );
    if (tree.emptyAfter.includes(i))
      lines.push([`${i}.1`, 'gone', 'gone', 'VERB', ...blank.slice(3), '_'].join('\t'));
  });
  return `${lines.join('\n')}\n`;
}

// The tree without word `i`: what hung from it hangs from nothing.
export function withoutWord(tree, i) {
  const moved = (h) => (h > i ? h - 1 : h);
  return {
    ...tree,
    words: tree.words
      .filter((_, k) => k !== i - 1)
      .map((w) => {
        const orphan = w.head === i;
        const deps = (w.deps || []).filter(([h]) => typeof h === 'number' && h !== i);
        return {
          ...w,
          head: orphan || w.head === null ? null : moved(w.head),
          deprel: orphan ? undefined : w.deprel,
          deps: deps.length ? deps.map(([h, label]) => [moved(h), label]) : null,
        };
      }),
    spans: tree.spans.filter((s) => s !== i && s + 1 !== i).map(moved),
    emptyAfter: [],
  };
}

// --- patterns ---

// Regexes, with `js` what the plain matcher tests where the text alone would
// mean something else to JavaScript.
const VALUE_REGEXES = [
  { src: 'e' },
  { src: '^S' },
  { src: 'o.$' },
  { src: '^[^N]' },
  { src: '^(NOUN|be)$' },
  { src: '\\\\' },
  { src: '^\\w+$', js: '^[\\p{Alphabetic}\\p{M}\\p{Nd}\\p{Pc}]+$' },
  { src: '^\\p{Lu}' },
  { src: 'é' },
  { src: '^.$' },
  { src: 's', i: true },
  { src: '^é', i: true },
];
// A label regex reads the tree, the enhanced graph's extra edges, or both,
// by how it opens (src/grew/edgeLabel.js).
const LABEL_REGEXES = [
  { src: '^n', js: '^n', graphs: ['tree'] },
  { src: '^o', js: '^o', graphs: ['tree'] },
  { src: 'subj', js: 'subj', graphs: ['tree', 'extra'] },
  { src: 'pass$', js: 'pass$', graphs: ['tree', 'extra'] },
  { src: 'o', js: 'o', graphs: ['tree', 'extra'] },
  { src: ':été', js: ':été', graphs: ['tree', 'extra'] },
  { src: 'E:obj', js: 'obj', graphs: ['extra'] },
  { src: '^E:n', js: '^n', graphs: ['extra'] },
];

const COLUMNS = { form: WORDS, lemma: WORDS, upos: UPOS, xpos: XPOS };
const valuesOf = (name) => COLUMNS[name.toLowerCase()] || FEATS[name] || ['Yes'];
const allPairs = Object.entries(FEATS).flatMap(([key, values]) => values.map((v) => `${key}=${v}`));

const featName = (r) =>
  r.weighted([
    [4, 'upos'],
    [2, 'lemma'],
    [2, 'form'],
    [1, 'xpos'],
    [2, 'Number'],
    [1, 'Case'],
    [1, 'Tense'],
    [1, 'Typo'],
    [0.2, 'UPOS'],
    [0.2, 'Lemma'],
    [0.2, 'Absent'],
    [0.7, 'FEATS'],
  ]);

function randomTest(r, name = featName(r)) {
  const values = name === 'FEATS' ? allPairs : valuesOf(name);
  return r.weighted([
    [6, () => ({ name, op: '=', values: [r.pick(values)] })],
    [2, () => ({ name, op: '=', values: [r.pick(values), r.pick(values)] })],
    [2, () => ({ name, op: '=', regex: r.pick(VALUE_REGEXES) })],
    [2, () => ({ name, op: '<>', values: [r.pick(values)] })],
    [1, () => ({ name, op: '<>', values: [r.pick(values), r.pick(values)] })],
    [name === 'form' ? 0.1 : 2, () => ({ name, op: 'absent' })],
    [1, () => ({ name, op: 'present', starred: r.chance(0.5) })],
  ])();
}

const randomLabel = (r) =>
  r.weighted([
    [3, () => null],
    [3, () => ({ labels: [r.pick(DEPRELS)] })],
    [2, () => ({ labels: [r.pick(DEPRELS), r.pick(DEPRELS)] })],
    [1, () => ({ labels: [`E:${r.pick(DEPRELS)}`] })],
    [1, () => ({ labels: [r.pick(DEPRELS), `E:${r.pick(DEPRELS)}`] })],
    [2, () => ({ labels: [r.pick([...DEPRELS, 'root'])], negated: true })],
    [1, () => ({ labels: [r.pick(DEPRELS), `E:${r.pick(DEPRELS)}`], negated: true })],
    [2, () => ({ parts: [[1, r.pick(['nsubj', 'obl', 'obj'])]] })],
    [1, () => ({ parts: [[2, r.pick(['pass', 'été'])]] })],
    [
      1,
      () => ({
        parts: [
          [1, 'nsubj'],
          [2, 'pass'],
        ],
      }),
    ],
    [1, () => ({ parts: [[1, r.pick(['nsubj', 'obj'])]], enhanced: r.chance(0.5) })],
    [0.5, () => ({ parts: [], enhanced: r.chance(0.5) })],
    [2, () => ({ regex: r.pick(LABEL_REGEXES) })],
    [0.4, () => ({ labels: ['root'] })],
    // Refused by both sides.
    [0.1, () => ({ parts: [['deep', 'x']] })],
  ])();

// One clause over nodes `a` and `b`. `negated` says it stands in a `without`,
// where the search refuses a few comparisons: they stay in, rarely.
function randomRelation(r, a, b, negated) {
  return r.weighted([
    [5, () => ({ kind: 'edge', from: a, to: b, label: randomLabel(r) })],
    [0.6, () => ({ kind: 'edge', from: a, to: '*', label: randomLabel(r) })],
    [0.6, () => ({ kind: 'edge', from: '*', to: b, label: randomLabel(r) })],
    [1, () => ({ kind: 'edge', from: '*', to: b, label: { labels: ['root'] } })],
    [0.4, () => ({ kind: 'edge', from: '*', to: '*', label: randomLabel(r) })],
    [1.5, () => ({ kind: 'next', left: a, right: b, turned: r.chance(0.3) })],
    [1.5, () => ({ kind: 'before', left: a, right: b, turned: r.chance(0.3) })],
    [
      1.5,
      () => ({
        kind: 'below',
        from: a,
        to: b,
        label: r.weighted([
          [6, null],
          [2, { labels: [r.pick(DEPRELS), r.pick(DEPRELS), 'obl'] }],
          [1, { labels: DEPRELS.map((l) => `E:${l}`) }],
          [0.2, { labels: ['obj'], negated: true }],
          [0.2, { labels: ['obj', 'E:obj'] }],
        ]),
      }),
    ],
    [
      2,
      () => {
        const name = r.pick(['lemma', 'upos', 'xpos', 'Number', 'Case']);
        const other = r.chance(0.1) ? r.pick(['upos', 'xpos', 'Tense', 'form']) : name;
        const feats = name === 'Number' || name === 'Case';
        const op = r.chance(negated ? 0.03 : 0.4) ? '<>' : '=';
        return negated && feats && r.chance(0.9)
          ? { kind: 'compare', a, b, name: 'lemma', other: 'lemma', op }
          : { kind: 'compare', a, b, name, other, op };
      },
    ],
    [
      1.5,
      () => ({
        kind: 'distance',
        fn: r.pick(['delta', 'length']),
        a,
        b,
        op: r.pick(['=', '<', '>', '<=', '>=']),
        n: r.chance(0.08) ? -1 - r.int(3) : r.int(4),
      }),
    ],
  ])();
}

const randomNode = (r, id) => ({
  kind: 'node',
  id,
  alts: Array.from({ length: r.chance(0.12) ? 2 : 1 }, () =>
    Array.from({ length: r.pick([0, 0, 1, 1, 2]) }, () => randomTest(r)),
  ),
});

const randomGlobal = (r) =>
  r.weighted([
    [4, () => ({ kind: 'flag', name: r.pick(['is_projective', 'is_not_projective']) })],
    [
      1,
      () => ({
        kind: 'flag',
        name: r.pick(['is_forest', 'is_not_forest', 'is_cyclic', 'is_not_cyclic']),
      }),
    ],
    [
      2,
      () => ({
        kind: 'meta',
        key: 'genre',
        op: r.pick(['=', '<>']),
        values: r.chance(0.3) ? ['news', '?x'] : [r.pick(GENRES)],
      }),
    ],
    [
      1,
      () => ({
        kind: 'meta',
        key: 'genre',
        op: '=',
        regex: r.pick([{ src: '^n' }, { src: ' ' }, { src: '.' }]),
      }),
    ],
    [
      1,
      () => ({ kind: 'meta', key: 'text', op: '=', regex: r.pick([{ src: 'du' }, { src: '^é' }]) }),
    ],
    [1, () => ({ kind: 'meta', key: 'text', op: r.pick(['=', '<>']), values: [r.pick(WORDS)] })],
    [0.6, () => ({ kind: 'meta', key: 'genre', op: 'present' })],
    [0.6, () => ({ kind: 'meta', key: 'genre', op: 'absent' })],
  ])();

// A lexicon of a rule, `lex.w` a lemma and `lex.p` a UPOS, with a clause or two
// that asks for its fields: in the pattern, and at times in a `with` or `without`.
function addLexicon(r, blocks, nodes) {
  const asks = () => {
    const [name, field] = r.pick([
      ['lemma', 'w'],
      ['upos', 'p'],
      ['Case', 'c'],
    ]);
    return { kind: 'test', id: r.pick(nodes), test: { name, op: '=', field } };
  };
  blocks.find((b) => b.type === 'pattern').items.push(asks());
  if (r.chance(0.6)) blocks.push({ type: 'without', items: [asks()] });
  if (r.chance(0.6)) blocks.push({ type: 'with', items: [asks()] });
  return Array.from({ length: 1 + r.int(5) }, () => ({
    w: r.pick(WORDS),
    p: r.pick(UPOS),
    c: r.pick(FEATS.Case),
  }));
}

// The clauses of a `with` or a `without`, over the pattern's `nodes` and words of
// the block's own. Every block draws its own words from the same few names, so two
// blocks often use one name, each for a word of its own. `edges` is how many
// edges the pattern names, `e1` on.
function filterClauses(r, type, nodes, edges) {
  const negated = type === 'without';
  // A `with` asks for little, so that it often holds, and in several ways.
  const relation = (a, b) => {
    const item = randomRelation(r, a, b, negated);
    return !negated && item.label && r.chance(0.6) ? { ...item, label: null } : item;
  };
  const items = [];
  const other = (id) => r.pick(nodes.length > 1 ? nodes.filter((n) => n !== id) : nodes);
  const locals = ['P', 'Q', 'R'].slice(
    0,
    r.weighted([
      [nodes.length ? 3 : 0, 0],
      [6, 1],
      [2, 2],
      [0.3, 3],
    ]),
  );
  if (!locals.length) {
    const id = r.pick(nodes);
    const kind = r.weighted([
      [5, 'node'],
      [5, 'relation'],
      [edges ? 3 : 0, 'edge'],
      [edges > 1 ? 3 : 0, 'cross'],
    ]);
    if (kind === 'node') items.push(randomNode(r, id));
    else if (kind === 'relation') items.push(relation(id, other(id)));
    else if (kind === 'cross') items.push({ kind, a: 'e1', b: 'e2' });
    else {
      // An edge the pattern names, asked about again.
      const [from, to] = r.pick([
        [id, '*'],
        ['*', id],
        ['*', '*'],
      ]);
      items.push({ kind, id: `e${1 + r.int(edges)}`, from, to, label: randomLabel(r) });
    }
  }
  locals.forEach((id, i) => {
    if (r.chance(negated ? 0.6 : 0.25)) items.push(randomNode(r, id));
    const near = [...nodes, ...locals.slice(0, i)];
    if (!near.length || r.chance(0.1)) {
      if (!items.length) items.push(randomNode(r, id));
      return;
    }
    const [a, b] = r.chance(0.5) ? [id, r.pick(near)] : [r.pick(near), id];
    items.push(relation(a, b));
  });
  // An edge the block names itself, which another block may name as well, and
  // at times one it crosses: a second of its own, or one of the pattern's.
  const own = items.filter((i) => i.kind === 'edge' && !i.id);
  if (own.length && r.chance(0.3)) {
    own[0].id = 'f1';
    if (!negated && r.chance(0.5)) {
      const ends = [...nodes, ...locals];
      const [from, to] = [r.pick(ends), r.pick(ends)];
      const second = edges && r.chance(0.5) ? 'e1' : 'f2';
      if (second === 'f2') items.push({ kind: 'edge', id: 'f2', from, to, label: null });
      items.push({ kind: 'cross', a: 'f1', b: second });
    }
  }
  return items;
}

// The ids a block writes with their `$`. It is written where a node is declared
// or ends an edge, and nowhere else.
export const markedIn = ({ items, loose = [] }) => {
  const written = items.flatMap((i) =>
    i.kind === 'node' ? [i.id] : ['edge', 'below'].includes(i.kind) ? [i.from, i.to] : [],
  );
  return loose.filter((id) => written.includes(id));
};

// `{ blocks: [{ type, items, loose }], lexicon }`, `loose` the nodes a block
// writes `X$`, `lexicon` the entries of a rule's lexicon.
export function randomPattern(r) {
  const nodes = ['X', 'Y', 'Z'].slice(
    0,
    r.weighted([
      [1, 0],
      [8, 1],
      [12, 2],
      [4, 3],
    ]),
  );
  const pattern = [];
  const other = (id) => r.pick(nodes.length > 1 ? nodes.filter((n) => n !== id) : nodes);
  let edges = 0;
  // Now and then two clauses name one edge, which both then speak of.
  const named = (item) => {
    if (item.kind !== 'edge' || !r.chance(0.3)) return item;
    if (!edges || !r.chance(0.2)) edges += 1;
    return { ...item, id: `e${edges}` };
  };
  nodes.forEach((id, i) => {
    if (r.chance(0.85) || nodes.length === 1) pattern.push(randomNode(r, id));
    if (i > 0) {
      const from = nodes[r.int(i)];
      const [a, b] = r.chance(0.5) ? [from, id] : [id, from];
      if (r.chance(0.9)) pattern.push(named(randomRelation(r, a, b, false)));
      else pattern.push({ kind: 'node', id, alts: [[]] });
    }
  });
  if (nodes.length && r.chance(0.2)) {
    const id = r.pick(nodes);
    pattern.push(named(randomRelation(r, id, other(id), false)));
  }
  if (nodes.length && r.chance(0.1))
    pattern.push({
      kind: 'test',
      id: r.pick(nodes),
      test: { ...randomTest(r, r.pick(['upos', 'lemma', 'Case'])), op: '=' },
    });
  // `X.upos = VERB` takes a value, so the test needs one.
  for (const item of pattern)
    if (item.kind === 'test') {
      if (!item.test.values && !item.test.regex) item.test.values = ['NOUN', 'Acc'];
      if (item.test.values && r.chance(0.3)) item.test.op = '<>';
    }
  if (r.chance(0.06)) {
    // Two named edges that cross, over nodes of their own or with one shared.
    pattern.length = 0;
    nodes.splice(0, nodes.length, 'X', 'Y', 'Z', 'W');
    edges = 2;
    pattern.push(
      { kind: 'edge', id: 'e1', from: 'X', to: 'Y', label: randomLabel(r) },
      { kind: 'edge', id: 'e2', from: r.chance(0.2) ? 'X' : 'Z', to: 'W', label: randomLabel(r) },
      { kind: 'cross', a: 'e1', b: 'e2' },
    );
  }

  const blocks = [];
  if (nodes.length) {
    const cut =
      pattern.length > 1 && r.chance(0.1) ? 1 + r.int(pattern.length - 1) : pattern.length;
    blocks.push({ type: 'pattern', items: pattern.slice(0, cut) });
    if (cut < pattern.length)
      blocks.push({ type: r.pick(['with', 'pattern']), items: pattern.slice(cut) });
  }

  // A clause cut off into a `with` takes the edge it names along.
  const patternEdges = new Set(
    blocks
      .filter((b) => b.type === 'pattern')
      .flatMap((b) => b.items)
      .filter((i) => i.kind === 'edge' && i.id)
      .map((i) => i.id),
  ).size;
  for (const [type, ...weights] of [
    ['with', 6, 3, 2, 0.4],
    ['without', 5, 4, 1.5, 0.5],
  ]) {
    const count = r.weighted(weights.map((w, n) => [w, n]));
    for (let k = 0; k < count; k += 1)
      blocks.push({ type, items: filterClauses(r, type, nodes, patternEdges) });
  }
  const globals = [];
  if (!nodes.length || r.chance(0.12)) globals.push(randomGlobal(r));
  if (globals.length && r.chance(0.15)) {
    const second = randomGlobal(r);
    if (JSON.stringify(second) !== JSON.stringify(globals[0])) globals.push(second);
  }
  if (globals.length) blocks.push({ type: 'global', items: globals });

  const lexicon = nodes.length && r.chance(0.06) ? addLexicon(r, blocks, nodes) : undefined;

  // A `$` is written of one node, in one block or in every block that has it.
  if (r.chance(0.12)) {
    const [block, id] =
      r.pick(
        blocks.flatMap((b) =>
          b.type === 'global'
            ? []
            : markedIn({ ...b, loose: ['X', 'Y', 'Z', 'W', 'P', 'Q', 'R'] }).map((n) => [b, n]),
        ),
      ) || [];
    if (id) for (const b of r.chance(0.5) ? blocks : [block]) b.loose = [id];
  }
  // The order the blocks are written in says nothing.
  if (r.chance(0.15)) blocks.reverse();
  return { blocks, lexicon };
}

// A pattern whose nodes may well stand on the root anchor, by a root with
// another label than `root`: labelled edges, few of them, in the pattern and in
// one or two `with` blocks. A rewrite asks for such sentences apart
// (rewrite/discovery.js), and any other pattern seldom depends on it.
export function randomAnchorPattern(r) {
  const label = () => ({ labels: [r.pick(DEPRELS), r.pick(DEPRELS), r.pick(DEPRELS)] });
  const clause = (ids) => {
    const a = r.pick(ids);
    const b = r.pick(ids.filter((id) => id !== a));
    return r.weighted([
      [8, () => ({ kind: 'edge', from: a, to: b, label: label() })],
      [2, () => ({ kind: 'before', left: a, right: b, turned: false })],
      [1, () => ({ kind: 'next', left: a, right: b, turned: false })],
      [1, () => ({ kind: 'below', from: a, to: b, label: null })],
    ])();
  };
  const nodes = ['X', 'Y', 'Z'].slice(0, 1 + r.int(3));
  const items = r.chance(0.4) || nodes.length === 1 ? [randomNode(r, 'X')] : [];
  if (nodes.length > 1) items.push(clause(nodes));
  const written = items.flatMap((i) => [i.id, i.from, i.to, i.left, i.right]);
  for (const id of nodes) if (!written.includes(id)) items.push({ kind: 'node', id, alts: [[]] });
  const blocks = [{ type: 'pattern', items }];
  for (let k = r.int(3); k >= 0; k -= 1) {
    const ids = [...nodes, ...['P', 'Q'].slice(0, 1 + r.int(2))];
    // Two blocks' own words are both the root anchor where each heads one word.
    const own = Array.from({ length: 1 + r.int(2) }, () =>
      r.chance(0.5) ? { kind: 'edge', from: 'P', to: r.pick(nodes), label: label() } : clause(ids),
    );
    const block = { type: 'with', items: own };
    const marked = markedIn({ ...block, loose: ids });
    if (marked.length && r.chance(0.5)) block.loose = [r.pick(marked)];
    blocks.push(block);
  }
  return { blocks };
}

// --- a pattern as Grew text ---

const BARE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const quoted = (v) => (BARE.test(v) ? v : `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
const valueText = ({ values, regex }) => {
  if (!regex) return values.map(quoted).join('|');
  return regex.i ? `/${regex.src}/i` : `re"${regex.src}"`;
};
const testText = (test) => {
  if (test.field) return `${test.name}=lex.${test.field}`;
  if (test.op === 'absent') return `!${test.name}`;
  if (test.op === 'present') return test.starred ? `${test.name}=*` : test.name;
  return `${test.name}${test.op}${valueText(test)}`;
};
const labelText = (label) => {
  if (label.regex) return `re"${label.regex.src}"`;
  if (label.labels)
    return `${label.negated ? '^' : ''}${label.labels.map((l) => `"${l}"`).join('|')}`;
  const parts = label.parts.map(([key, value]) => `${key}="${value}"`);
  if (label.enhanced !== undefined) parts.push(label.enhanced ? 'enhanced=yes' : '!enhanced');
  return parts.join(', ');
};

function itemText(item, loose = []) {
  const node = (id) => (loose.includes(id) ? `${id}$` : id);
  switch (item.kind) {
    case 'node':
      return `${node(item.id)} ${item.alts.map((alt) => `[${alt.map(testText).join(', ')}]`).join('|')}`;
    case 'test':
      return `${item.id}.${testText(item.test)}`;
    case 'edge':
    case 'below': {
      const arrow = `${item.label ? `-[${labelText(item.label)}]` : ''}${item.kind === 'edge' ? '->' : '->>'}`;
      return `${item.id ? `${item.id}: ` : ''}${node(item.from)} ${arrow} ${node(item.to)}`;
    }
    case 'next':
    case 'before': {
      const signs = item.kind === 'next' ? ['<', '>'] : ['<<', '>>'];
      return item.turned
        ? `${item.right} ${signs[1]} ${item.left}`
        : `${item.left} ${signs[0]} ${item.right}`;
    }
    case 'compare':
      return `${item.a}.${item.name} ${item.op} ${item.b}.${item.other}`;
    case 'distance':
      return `${item.fn}(${item.a},${item.b}) ${item.op} ${item.n}`;
    case 'cross':
      return `${item.a} >< ${item.b}`;
    case 'flag':
      return item.name;
    case 'meta':
      if (item.op === 'absent') return `!${item.key}`;
      if (item.op === 'present') return `${item.key} = *`;
      return `${item.key} ${item.op} ${valueText(item)}`;
    default:
      throw new Error(`No text for ${item.kind}`);
  }
}

export const patternText = ({ blocks, lexicon }) => {
  const texts = blocks.map(
    ({ type, items, loose }) =>
      `${type} { ${items.map((item) => itemText(item, loose)).join('; ')} }`,
  );
  if (!lexicon) return texts.join(' ');
  // Only a rule has a lexicon. What its commands say is nothing to the matching.
  const rows = lexicon.map(({ w, p, c }) => [w, p, c].join('\t'));
  return `${texts.join(' ')} commands { X.Done = Yes }\n#BEGIN lex\nw\tp\tc\n${rows.join('\n')}\n#END`;
};

// Every pattern one step smaller: a block, a clause, a feature test or a `$`
// left out.
export function smallerPatterns(q) {
  const out = [];
  const replaced = (list, i, ...value) => [...list.slice(0, i), ...value, ...list.slice(i + 1)];
  q.blocks.forEach((block, b) => {
    if (q.blocks.length > 1) out.push({ ...q, blocks: replaced(q.blocks, b) });
    const swap = (items) => ({ ...q, blocks: replaced(q.blocks, b, { ...block, items }) });
    if (block.loose)
      out.push({ ...q, blocks: replaced(q.blocks, b, { ...block, loose: undefined }) });
    block.items.forEach((item, i) => {
      if (block.items.length > 1) out.push(swap(replaced(block.items, i)));
      if (item.kind === 'node') {
        item.alts.forEach((alt, a) => {
          if (item.alts.length > 1)
            out.push(swap(replaced(block.items, i, { ...item, alts: replaced(item.alts, a) })));
          alt.forEach((_, t) => {
            const alts = replaced(item.alts, a, replaced(alt, t));
            out.push(swap(replaced(block.items, i, { ...item, alts })));
          });
        });
      }
      if (item.label) out.push(swap(replaced(block.items, i, { ...item, label: null })));
      if (item.kind === 'edge' && item.id && !block.items.some((x) => x.kind === 'cross'))
        out.push(swap(replaced(block.items, i, { ...item, id: undefined })));
    });
  });
  return out;
}
