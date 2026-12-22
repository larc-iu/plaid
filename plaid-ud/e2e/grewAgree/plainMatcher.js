// A third reading of a Grew pattern, for grew-agree.spec.js alone: every
// assignment of words to nodes, tried one by one over the generated tree. It
// is slow and short on purpose. It shares no code with src/grew, reads the
// generated objects and not the CoNLL-U or the pattern's text, and so catches
// a mistake the search and the rule matcher make alike.
//
// Word 0 is the root anchor, Grew's node before the first word, which carries
// the root's edge. A rule may match it (`anchor: true`), while a search
// answers with words alone (`anchor: false`).
//
// How the blocks go together is taken from https://grew.fr/doc/request/, not from
// the app. The matchings are those of "the union of" the `pattern` items, which
// place nodes and edges alone: "for each positive filtering item, remove from M
// the matchings that do not satisfy it", and "for each negative filtering item,
// remove from M the matchings that satisfy it", all of them "interpreted
// independently". So a filter only ever takes matchings away, and what it names
// beyond the pattern is known in that block and nowhere else. `X$` "can be mapped
// to any node", taken or not. The page does not say how far a `$` written in one
// block reaches: here a node of the pattern has it wherever it is written, and a
// name of a block's own in that block.

import { markedIn } from './generate.js';

const nfc = (v) => String(v).normalize('NFC');

// The tree's edges, each `{ from, to, label, extra }`. DEPS names an extra edge
// of the enhanced graph where it is not the tree's own.
function edgesOf(tree) {
  const out = [];
  tree.words.forEach((w, k) => {
    const to = k + 1;
    if (w.head !== null) out.push({ from: w.head, to, label: w.deprel, extra: false });
    for (const [from, label] of w.deps || []) {
      if (typeof from !== 'number' || (from === w.head && label === w.deprel)) continue;
      if (!out.some((e) => e.extra && e.from === from && e.to === to && e.label === label))
        out.push({ from, to, label, extra: true });
    }
  });
  return out;
}

export const edgeKey = (from, to, label, extra) =>
  `${from}>${to}:${extra ? 'E:' : ''}${nfc(label)}`;

const COLUMNS = ['form', 'lemma', 'upos', 'xpos'];

// Every value a word has under a name: a file may give it one feature twice.
function valuesOf(tree, i, name) {
  const column = COLUMNS.find((c) => c === name.toLowerCase());
  if (i === 0) return column === 'form' ? ['__0__'] : [];
  const word = tree.words[i - 1];
  return [column ? word[column] : word.feats[name]].flat().filter((v) => v !== undefined);
}

const fits = (value, { values, regex }) =>
  regex
    ? new RegExp(regex.js ?? regex.src, regex.i ? 'iu' : 'u').test(nfc(value))
    : values.some((v) => nfc(v) === nfc(value));

function testHolds(tree, i, test) {
  // FEATS is the word's features as a whole, and one of them has to fit.
  const held =
    test.name === 'FEATS'
      ? Object.keys(i ? tree.words[i - 1].feats : {}).flatMap((key) =>
          valuesOf(tree, i, key).map((value) => `${key}=${value}`),
        )
      : valuesOf(tree, i, test.name);
  if (test.field) return held.length > 0; // which value, `entriesFor` says
  if (test.op === 'absent') return held.length === 0;
  if (test.op === 'present') return held.length > 0;
  return held.some((v) => fits(v, test) === (test.op === '='));
}

function labelHolds(edge, label) {
  if (!label) return true;
  const bare = nfc(edge.label);
  if (label.regex)
    return (
      label.regex.graphs.includes(edge.extra ? 'extra' : 'tree') &&
      new RegExp(label.regex.js, 'u').test(bare)
    );
  if (label.labels) {
    const listed = label.labels.some((l) => nfc(l) === `${edge.extra ? 'E:' : ''}${bare}`);
    return listed !== Boolean(label.negated);
  }
  if (label.enhanced !== undefined && label.enhanced !== edge.extra) return false;
  return label.parts.every(([n, part]) => bare.split(':')[n - 1] === nfc(part));
}

function below(edges, from, label) {
  const found = new Set();
  const visit = (i) => {
    for (const e of edges) {
      if (e.from !== i || found.has(e.to)) continue;
      if (label ? !labelHolds(e, label) : e.extra) continue;
      found.add(e.to);
      visit(e.to);
    }
  };
  visit(from);
  return found;
}

const compare = { '=': (x, n) => x === n, '<': (x, n) => x < n, '>': (x, n) => x > n };
compare['<='] = (x, n) => !compare['>'](x, n);
compare['>='] = (x, n) => !compare['<'](x, n);

const crosses = (e, f) => {
  const [a, b] = [e.from, e.to].sort((x, y) => x - y);
  const [c, d] = [f.from, f.to].sort((x, y) => x - y);
  return (a < c && c < b && b < d) || (c < a && a < d && d < b);
};

function clauseHolds(tree, edges, item, at, named) {
  switch (item.kind) {
    case 'node':
      return item.alts.some((alt) => alt.every((test) => testHolds(tree, at[item.id], test)));
    case 'test':
      return testHolds(tree, at[item.id], item.test);
    case 'below':
      return below(edges, at[item.from], item.label).has(at[item.to]);
    case 'next':
      return at[item.right] === at[item.left] + 1;
    case 'before':
      return at[item.left] < at[item.right];
    case 'compare': {
      const others = valuesOf(tree, at[item.b], item.other);
      return valuesOf(tree, at[item.a], item.name).some((a) =>
        others.some((b) => (nfc(a) === nfc(b)) === (item.op === '=')),
      );
    }
    case 'distance': {
      const delta = at[item.b] - at[item.a];
      return compare[item.op](item.fn === 'length' ? Math.abs(delta) : delta, item.n);
    }
    case 'cross':
      return crosses(named[item.a], named[item.b]);
    default:
      throw new Error(`No reading of ${item.kind}`);
  }
}

const nodesOf = (items) => {
  const ids = items.flatMap((i) => {
    if (i.kind === 'node' || i.kind === 'test') return [i.id];
    if (i.kind === 'cross') return [];
    return [i.from, i.to, i.left, i.right, i.a, i.b];
  });
  return [...new Set(ids.filter((id) => id && id !== '*'))];
};

function globalHolds(tree, edges, item, text) {
  if (item.kind === 'meta') {
    const value = item.key === 'text' ? text : tree[item.key];
    if (item.op === 'absent') return value === undefined;
    if (item.op === 'present') return value !== undefined;
    if (value === undefined) return false;
    // A comment with no value holds no text, so it is none of those named.
    if (value === true) return item.op === '<>';
    return fits(value, item) === (item.op === '=');
  }
  // Heads are drawn so that no sentence has a cycle or a word two heads.
  const arcs = edges.filter((e) => !e.extra);
  const crossing = arcs.some((e) => arcs.some((f) => crosses(e, f)));
  return {
    // The root's arc comes from the anchor, before every word, so an arc over
    // the root word crosses it and needs no test of its own.
    is_projective: !crossing,
    is_not_projective: crossing,
    is_forest: true,
    is_not_forest: false,
    is_cyclic: false,
    is_not_cyclic: true,
  }[item.name];
}

// The entries of a lexicon that say what the clauses ask of it: one entry has to
// answer every clause.
const entriesFor = (tree, entries, items, at) =>
  items
    .filter((i) => i.kind === 'test' && i.test.field)
    .reduce(
      (left, { id, test }) =>
        left.filter((e) =>
          valuesOf(tree, at[id], test.name).some((v) => nfc(v) === nfc(e[test.field])),
        ),
      entries,
    );

// Every match in `tree`: `{ nodes: { X: 2 }, edges: { e: '1>2:obj' } }`, the
// edges those the pattern names.
export function plainMatches({ blocks, lexicon = [null] }, tree, text, { anchor }) {
  const edges = edgesOf(tree);
  const itemsOf = (...types) =>
    blocks.filter((b) => types.includes(b.type)).flatMap((b) => b.items);
  if (!itemsOf('global').every((item) => globalHolds(tree, edges, item, text))) return [];

  const words = tree.words.map((_, k) => k + 1);
  if (anchor) words.unshift(0);

  // Calls `found` with every way to place the clauses' nodes on words and
  // their named edges on edges, on top of what is placed already.
  function place(items, loose, at0, named0, found) {
    const free = nodesOf(items).filter((id) => !(id in at0));
    const edgeItems = items.filter((i) => i.kind === 'edge');
    const ends = (i, at) =>
      edges.filter(
        (e) =>
          (i.from === '*' || e.from === at[i.from]) &&
          (i.to === '*' || e.to === at[i.to]) &&
          labelHolds(e, i.label),
      );
    const placeEdges = (k, at, named) => {
      if (k === edgeItems.length) {
        const rest = items.filter((i) => i.kind === 'cross');
        if (rest.every((i) => clauseHolds(tree, edges, i, at, named))) found(at, named);
        return;
      }
      const { id } = edgeItems[k];
      // A name says one edge, however many clauses give it.
      const choices = ends(edgeItems[k], at).filter((e) => !named[id] || named[id] === e);
      if (id) for (const e of choices) placeEdges(k + 1, at, { ...named, [id]: e });
      else if (choices.length) placeEdges(k + 1, at, named);
    };
    const placeNodes = (k, at) => {
      const ready = items.filter((i) => i.kind !== 'cross' && nodesOf([i]).every((id) => id in at));
      const holds = (i) =>
        i.kind === 'edge' ? ends(i, at).length > 0 : clauseHolds(tree, edges, i, at, {});
      if (!ready.every(holds)) return;
      if (k === free.length) {
        placeEdges(0, at, named0);
        return;
      }
      for (const word of words) {
        const taken = Object.entries(at).some(([id, w]) => w === word && !loose.includes(id));
        if (!taken || loose.includes(free[k])) placeNodes(k + 1, { ...at, [free[k]]: word });
      }
    };
    placeNodes(0, at0);
  }

  const out = [];
  const pattern = itemsOf('pattern');
  const ofPattern = nodesOf(pattern);
  const loose = blocks.flatMap(markedIn).filter((id) => ofPattern.includes(id));
  place(pattern, loose, {}, {}, (at, named) => {
    const entries = entriesFor(tree, lexicon, pattern, at);
    if (!entries.length) return;
    // Whether the match satisfies a filter: its clauses hold as well in some way.
    const satisfies = (block) => {
      let holds = false;
      place(block.items, [...loose, ...markedIn(block)], at, named, (inner) => {
        holds ||= entriesFor(tree, entries, block.items, inner).length > 0;
      });
      return holds;
    };
    const filters = (type) => blocks.filter((b) => b.type === type);
    if (!filters('with').every(satisfies) || filters('without').some(satisfies)) return;
    const keys = Object.entries(named).map(([id, e]) => [
      id,
      edgeKey(e.from, e.to, e.label, e.extra),
    ]);
    out.push({ nodes: at, edges: Object.fromEntries(keys) });
  });
  return out;
}
